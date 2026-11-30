import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { cleanDatabase, createTestTenant } from "../helpers/db";
import { db } from "@/lib/db";
import { agentHealth, agents, contentReleases } from "@/lib/db/schema";
import { loadRings } from "@/lib/content/rings";
import { FLEET_PAGE_SIZE, loadFleet } from "@/lib/fleet/fleet";

// How the fleet's loaders read agents, their stored beacons and the rings' releases, on a real
// database: the console's rings and hosts views are built from these.

const NOW = new Date("2026-10-01T12:00:00Z");

type AgentSeed = {
  ring: string;
  lastSeen: Date;
  /** A stored beacon with these sensors; none when absent. */
  sensors?: { name: string; silent: boolean }[];
  lossObservedAt?: Date;
  counters?: Partial<Record<"iocIndicators" | "iocFindings" | "iocCooledDown", bigint>>;
};

async function seedAgents(tenantId: string, seeds: AgentSeed[]): Promise<string[]> {
  const ids = seeds.map(() => randomUUID());
  await db
    .insert(agents)
    .values(seeds.map((seed, i) => ({ id: ids[i], tenantId, ring: seed.ring, enrollmentId: `e-${ids[i]}`, hostname: `h${i}`, lastSeen: seed.lastSeen })));
  const beacons = seeds.flatMap((seed, i) =>
    seed.sensors
      ? [
          {
            agentId: ids[i],
            tenantId,
            beaconAt: NOW,
            receivedAt: NOW,
            agentVersion: "0.1.0",
            spoolBytes: BigInt(0),
            spoolDropped: BigInt(0),
            enrichDropped: BigInt(0),
            lossObservedAt: seed.lossObservedAt ?? null,
            sensors: seed.sensors.map((sensor) => ({ ...sensor, pulse_count: 1 })),
            ...seed.counters,
          },
        ]
      : []
  );
  // An insert of no rows is refused, where Prisma's createMany wrote nothing.
  if (beacons.length > 0) await db.insert(agentHealth).values(beacons);
  return ids;
}

async function seedReleases(tenantId: string, releases: Record<string, Array<[version: number, status: string]>>) {
  await db.insert(contentReleases).values(
    Object.entries(releases).flatMap(([ring, rows]) =>
      rows.map(([releaseVersion, status]) => ({
        tenantId,
        ring,
        releaseVersion,
        manifestUrl: `storage://manifests/content-${ring}-v${releaseVersion}.json`,
        manifestSha256: "a".repeat(64),
        status,
        releasedAt: new Date("2026-09-30T00:00:00Z"),
      }))
    )
  );
}

let tenantId: string;

beforeEach(async () => {
  await cleanDatabase();
  tenantId = (await createTestTenant()).id;
});

afterAll(async () => {
  await cleanDatabase();
});

describe("loadRings (issue #83)", () => {
  it("shows a halted newest release and offers no content until resume or rollback", async () => {
    await seedReleases(tenantId, { canary_0: [[5, "halted"], [4, "active"]] });
    const { rings } = await loadRings(db, tenantId, NOW);
    expect(rings.find((r) => r.ring === "canary_0")).toMatchObject({ rollout: "halted", latestVersion: 5, servedVersion: null });
  });

  it("reports a ring with no release, and one whose every release was rolled back", async () => {
    await seedReleases(tenantId, { canary_1: [[2, "rolled_back"]] });
    const { rings } = await loadRings(db, tenantId, NOW);
    expect(rings.find((r) => r.ring === "canary_0")).toMatchObject({ rollout: "no_release", latestVersion: null, servedVersion: null });
    expect(rings.find((r) => r.ring === "canary_1")).toMatchObject({ rollout: "rolled_back", latestVersion: 2, servedVersion: null });
  });

  it("says whether a serving or halted ring has an earlier release to roll back to, and nothing else does", async () => {
    const empty = await loadRings(db, tenantId, NOW);
    expect(empty.rings.every((r) => r.hasEarlierRelease === false)).toBe(true);

    await seedReleases(tenantId, {
      canary_0: [[2, "active"], [1, "rolled_back"]],
      canary_1: [[1, "active"]],
      canary_2: [[3, "halted"], [2, "active"]],
      prod: [[2, "rolled_back"], [1, "active"]],
    });
    const { rings } = await loadRings(db, tenantId, NOW);
    const has = (ring: string) => rings.find((r) => r.ring === ring)?.hasEarlierRelease;
    expect(has("canary_0")).toBe(true); // an earlier release of any status is a target, as in the route
    expect(has("canary_1")).toBe(false); // a single release
    expect(has("canary_2")).toBe(true);
    expect(has("prod")).toBe(false); // already rolled back: nothing to offer
  });

  it("serves the newest active release, not the newest of any status", async () => {
    await seedReleases(tenantId, { prod: [[3, "rolled_back"], [2, "active"], [1, "active"]] });
    const { rings } = await loadRings(db, tenantId, NOW);
    expect(rings.find((r) => r.ring === "prod")).toMatchObject({ rollout: "rolled_back", latestVersion: 3, servedVersion: 2 });
  });

  it("counts each ring's agents by health status and keeps the rings apart", async () => {
    const recent = new Date(NOW.getTime() - 1000);
    const old = new Date(NOW.getTime() - 3_600_000);
    await seedReleases(tenantId, { prod: [[1, "active"]] });
    await seedAgents(tenantId, [
      { ring: "prod", lastSeen: recent, sensors: [{ name: "s", silent: false }] },
      { ring: "prod", lastSeen: recent, sensors: [{ name: "s", silent: true }] },
      { ring: "prod", lastSeen: old },
      { ring: "canary_0", lastSeen: recent },
    ]);
    const { rings } = await loadRings(db, tenantId, NOW);
    const prod = rings.find((r) => r.ring === "prod");
    expect(prod).toMatchObject({ rollout: "serving", agents: 3 });
    expect(prod?.byStatus).toEqual({ healthy: 1, degraded: 1, silent: 1, no_beacon: 0 });
    expect(rings.find((r) => r.ring === "canary_0")?.agents).toBe(1);
  });

  it("counts a host that lost telemetry recently as degraded in its ring (#83)", async () => {
    const recent = new Date(NOW.getTime() - 1000);
    await seedAgents(tenantId, [
      { ring: "prod", lastSeen: recent, sensors: [{ name: "s", silent: false }] },
      { ring: "prod", lastSeen: recent, sensors: [{ name: "s", silent: false }], lossObservedAt: new Date(NOW.getTime() - 60_000) },
    ]);
    const { rings } = await loadRings(db, tenantId, NOW);
    expect(rings.find((r) => r.ring === "prod")?.byStatus).toEqual({ healthy: 1, degraded: 1, silent: 0, no_beacon: 0 });
  });

  it("says when the agent counts cover only one page of the fleet", async () => {
    expect((await loadRings(db, tenantId, NOW)).truncated).toBe(false);
    await seedAgents(tenantId, Array.from({ length: FLEET_PAGE_SIZE }, () => ({ ring: "prod", lastSeen: NOW })));
    expect((await loadRings(db, tenantId, NOW)).truncated).toBe(true);
  });
});

describe("loadFleet and the IOC counters", () => {
  const at = new Date(NOW.getTime() + 30_000);

  it("carries the three counters from the stored beacon as numbers", async () => {
    await seedAgents(tenantId, [
      { ring: "canary_0", lastSeen: NOW, sensors: [], counters: { iocIndicators: BigInt(12000), iocFindings: BigInt(4), iocCooledDown: BigInt(31) } },
    ]);
    const [agent] = await loadFleet(db, tenantId, at);
    expect(agent.health).toMatchObject({ iocIndicators: 12000, iocFindings: 4, iocCooledDown: 31 });
  });

  it("leaves an agent with no beacon without health", async () => {
    await seedAgents(tenantId, [{ ring: "canary_0", lastSeen: NOW }]);
    const [agent] = await loadFleet(db, tenantId, at);
    expect(agent.health).toBeNull();
  });
});
