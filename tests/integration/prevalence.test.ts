import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { cleanDatabase, createTestAgent, createTestTenant } from "../helpers/db";
import {
  aggregateSightings,
  getPrevalence,
  getSightingsOf,
  MAX_PIVOT_HOSTS,
  recordObservations,
  recordSightings,
} from "@/lib/prevalence/prevalence";
import { db } from "@/lib/db";
import { prevalenceSightings } from "@/lib/db/schema";

const OBS = [{ kind: "sha256" as const, key: "b".repeat(64) }];

describe("prevalence counters (real database)", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });

  it("counts distinct hosts, not events", async () => {
    const tenant = await createTestTenant();
    const a = await createTestAgent(tenant.id);
    const b = await createTestAgent(tenant.id);
    const day = (d: number) => new Date(Date.UTC(2026, 8, d));
    await recordObservations(db, tenant.id, a.id, day(1), OBS);
    await recordObservations(db, tenant.id, a.id, day(2), OBS);
    await recordObservations(db, tenant.id, b.id, day(3), OBS);

    const p = await getPrevalence(db, tenant.id, "sha256", OBS[0].key);
    expect(p).toMatchObject({ hostCount: 2, eventCount: 3, firstSeen: day(1), lastSeen: day(3) });
  });

  it("never moves first_seen later when an old event arrives after a new one", async () => {
    const tenant = await createTestTenant();
    const a = await createTestAgent(tenant.id);
    await recordObservations(db, tenant.id, a.id, new Date(Date.UTC(2026, 8, 20)), OBS);
    await recordObservations(db, tenant.id, a.id, new Date(Date.UTC(2026, 8, 5)), OBS);

    const p = await getPrevalence(db, tenant.id, "sha256", OBS[0].key);
    expect(p?.firstSeen).toEqual(new Date(Date.UTC(2026, 8, 5)));
    expect(p?.lastSeen).toEqual(new Date(Date.UTC(2026, 8, 20)));
  });

  it("keeps tenants apart", async () => {
    const t1 = await createTestTenant();
    const t2 = await createTestTenant();
    const a = await createTestAgent(t1.id);
    await recordObservations(db, t1.id, a.id, new Date(), OBS);

    expect(await getPrevalence(db, t2.id, "sha256", OBS[0].key)).toBeNull();
  });

  it("adds a batch's counts to what the agent already had", async () => {
    const tenant = await createTestTenant();
    const a = await createTestAgent(tenant.id);
    const k = { kind: "domain" as const, key: "batch.example" };
    await recordObservations(db, tenant.id, a.id, new Date(Date.UTC(2026, 8, 10)), [k]);
    const batch = [3, 1, 2].map((d) => ({ at: new Date(Date.UTC(2026, 8, d)), observations: [k] }));
    await recordSightings(db, tenant.id, a.id, aggregateSightings(batch));

    const p = await getPrevalence(db, tenant.id, "domain", k.key);
    expect(p).toMatchObject({
      hostCount: 1,
      eventCount: 4,
      firstSeen: new Date(Date.UTC(2026, 8, 1)),
      lastSeen: new Date(Date.UTC(2026, 8, 10)),
    });
  });

  it("writes more rows than one statement carries", async () => {
    // Crosses the per-statement row chunk (1000), so the second statement runs too.
    const tenant = await createTestTenant();
    const a = await createTestAgent(tenant.id);
    const at = new Date(Date.UTC(2026, 8, 5));
    const observations = Array.from({ length: 1500 }, (_, i) => ({
      kind: "domain" as const,
      key: `bulk-${i}.example`,
    }));
    await recordSightings(db, tenant.id, a.id, aggregateSightings([{ at, observations }]));

    expect(await db.$count(prevalenceSightings, eq(prevalenceSightings.tenantId, tenant.id))).toBe(1500);
  });

  it("records nothing for an event with no observations", async () => {
    const tenant = await createTestTenant();
    const a = await createTestAgent(tenant.id);
    await recordObservations(db, tenant.id, a.id, new Date(), []);

    expect(await db.$count(prevalenceSightings, eq(prevalenceSightings.tenantId, tenant.id))).toBe(0);
  });
});

describe("getSightingsOf (real database)", () => {
  const SHA = "c".repeat(64);
  const day = (d: number) => new Date(Date.UTC(2026, 8, 1) + d * 60_000);

  /** One sighting of SHA per host, the n-th host seen last at day(n). */
  async function sightedOn(tenantId: string, hosts: number) {
    await db.insert(prevalenceSightings).values(Array.from({ length: hosts }, (_, n) => ({ tenantId, agentId: `agent-${n}`, kind: "sha256", key: SHA, firstSeen: day(0), lastSeen: day(n), count: 1 })));
  }

  beforeEach(async () => {
    await cleanDatabase();
  });

  it("returns null for a key this tenant has never seen", async () => {
    const tenant = await createTestTenant();
    const other = await createTestTenant();
    await sightedOn(other.id, 1);

    expect(await getSightingsOf(db, tenant.id, "sha256", SHA)).toBeNull();
  });

  it("lists one row per host, last seen first, unflagged when under the cap", async () => {
    const tenant = await createTestTenant();
    await sightedOn(tenant.id, 2);

    expect(await getSightingsOf(db, tenant.id, "sha256", SHA)).toEqual({
      sightings: [
        { agentId: "agent-1", firstSeen: day(0), lastSeen: day(1), count: 1 },
        { agentId: "agent-0", firstSeen: day(0), lastSeen: day(0), count: 1 },
      ],
      truncated: false,
    });
  });

  it("caps at MAX_PIVOT_HOSTS and reports the truncation, not a silent cut", async () => {
    const tenant = await createTestTenant();
    await sightedOn(tenant.id, MAX_PIVOT_HOSTS + 1);

    const page = await getSightingsOf(db, tenant.id, "sha256", SHA);
    expect(page?.sightings).toHaveLength(MAX_PIVOT_HOSTS);
    expect(page?.truncated).toBe(true);
    // The oldest-seen host is the one cut.
    expect(page?.sightings.map((s) => s.agentId)).not.toContain("agent-0");
  });

  it("is not truncated at exactly MAX_PIVOT_HOSTS hosts", async () => {
    const tenant = await createTestTenant();
    await sightedOn(tenant.id, MAX_PIVOT_HOSTS);

    const page = await getSightingsOf(db, tenant.id, "sha256", SHA);
    expect(page?.sightings).toHaveLength(MAX_PIVOT_HOSTS);
    expect(page?.truncated).toBe(false);
  });
});
