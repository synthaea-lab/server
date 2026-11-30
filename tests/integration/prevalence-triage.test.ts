import { beforeEach, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { cleanDatabase, createTestAgent, createTestTenant } from "../helpers/db";
import {
  getPrevalenceBatch,
  MAX_LOOKUPS,
  prevalenceKey,
  prunePrevalence,
  recordObservations,
} from "@/lib/prevalence/prevalence";
import { db } from "@/lib/db";
import { prevalenceSightings } from "@/lib/db/schema";

const day = (d: number) => new Date(Date.UTC(2026, 8, d));
const domain = (n: number) => ({ kind: "domain" as const, key: `d${n}.example` });

async function seed(tenantId: string, agentId: string, n: number, at: Date) {
  for (let i = 0; i < n; i++) await recordObservations(db, tenantId, agentId, at, [domain(i)]);
}

describe("prevalence batch lookup and pruning (real database)", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });

  it("looks several keys up at once and only within the tenant", async () => {
    const t1 = await createTestTenant();
    const t2 = await createTestTenant();
    const a = await createTestAgent(t1.id);
    const b = await createTestAgent(t1.id);
    const other = await createTestAgent(t2.id);
    await recordObservations(db, t1.id, a.id, day(2), [domain(1), domain(2)]);
    await recordObservations(db, t1.id, b.id, day(9), [domain(1)]);
    await recordObservations(db, t2.id, other.id, day(1), [domain(1), domain(3)]);

    const found = await getPrevalenceBatch(db, t1.id, [domain(1), domain(2), domain(3)]);

    expect(found.get(prevalenceKey("domain", "d1.example"))).toMatchObject({
      hostCount: 2,
      firstSeen: day(2),
      lastSeen: day(9),
    });
    expect(found.get(prevalenceKey("domain", "d2.example"))?.hostCount).toBe(1);
    expect(found.has(prevalenceKey("domain", "d3.example"))).toBe(false); // only the other tenant saw it
  });

  it("drops sightings not renewed since the cutoff and keeps the recent ones", async () => {
    const t = await createTestTenant();
    const a = await createTestAgent(t.id);
    await recordObservations(db, t.id, a.id, day(1), [domain(1)]);
    await recordObservations(db, t.id, a.id, day(25), [domain(2)]);

    const r = await prunePrevalence(db, { olderThan: day(10), maxRowsPerTenant: 1000 });

    expect(r).toEqual({ expired: 1, overCap: 0 });
    const left = await db.query.prevalenceSightings.findMany({ where: eq(prevalenceSightings.tenantId, t.id) });
    expect(left.map((s) => s.key)).toEqual(["d2.example"]);
  });

  it("trims a tenant over the cap to its newest rows and leaves other tenants alone", async () => {
    const big = await createTestTenant();
    const small = await createTestTenant();
    const ba = await createTestAgent(big.id);
    const sa = await createTestAgent(small.id);
    for (let i = 0; i < 6; i++) {
      await recordObservations(db, big.id, ba.id, day(10 + i), [domain(i)]); // d0 oldest … d5 newest
    }
    await seed(small.id, sa.id, 3, day(1));

    const r = await prunePrevalence(db, { olderThan: day(1), maxRowsPerTenant: 4 });

    expect(r.overCap).toBe(2);
    const kept = await db.query.prevalenceSightings.findMany({
      where: eq(prevalenceSightings.tenantId, big.id),
      orderBy: asc(prevalenceSightings.key),
    });
    expect(kept.map((s) => s.key)).toEqual(["d2.example", "d3.example", "d4.example", "d5.example"]);
    expect(await db.$count(prevalenceSightings, eq(prevalenceSightings.tenantId, small.id))).toBe(3);
  });

  it("sums the events across the hosts of a key", async () => {
    const t = await createTestTenant();
    const a = await createTestAgent(t.id);
    const b = await createTestAgent(t.id);
    for (const agent of [a, a, b]) await recordObservations(db, t.id, agent.id, day(3), [domain(1)]);

    const found = await getPrevalenceBatch(db, t.id, [domain(1)]);

    expect(found.get(prevalenceKey("domain", "d1.example"))).toEqual({ hostCount: 2, eventCount: 3, firstSeen: day(3), lastSeen: day(3) });
  });

  it("answers an empty map when there is nothing to look up", async () => {
    const t = await createTestTenant();

    expect((await getPrevalenceBatch(db, t.id, [])).size).toBe(0);
  });

  it("never looks up more than MAX_LOOKUPS keys", async () => {
    const t = await createTestTenant();
    const a = await createTestAgent(t.id);
    const many = Array.from({ length: MAX_LOOKUPS + 50 }, (_, i) => domain(i));
    await recordObservations(db, t.id, a.id, day(3), many);

    const found = await getPrevalenceBatch(db, t.id, many);

    expect(found.size).toBe(MAX_LOOKUPS);
    expect(found.has(prevalenceKey("domain", domain(MAX_LOOKUPS).key))).toBe(false);
  });

  it("trims nothing from a tenant exactly at the cap", async () => {
    const t = await createTestTenant();
    const a = await createTestAgent(t.id);
    await seed(t.id, a.id, 4, day(5));

    expect(await prunePrevalence(db, { olderThan: day(1), maxRowsPerTenant: 4 })).toEqual({ expired: 0, overCap: 0 });
    expect(await db.$count(prevalenceSightings, eq(prevalenceSightings.tenantId, t.id))).toBe(4);
  });
});
