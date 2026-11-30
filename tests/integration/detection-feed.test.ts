import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { detections } from "@/lib/db/schema";
import { loadDetectionFeed, type FeedFilter } from "@/lib/detections/feed";
import { cleanDatabase, createTestAgent, createTestCase, createTestDetection, createTestTenant } from "../helpers/db";

const everything: FeedFilter = { severity: null, ungrouped: false, after: null };
const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 12, minute));

describe("loadDetectionFeed (real database)", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });
  afterAll(async () => {
    await cleanDatabase();
  });

  it("lists the tenant's detections newest first with their host, never another tenant's", async () => {
    const tenant = await createTestTenant();
    const other = await createTestTenant();
    const agent = await createTestAgent(tenant.id, undefined, { hostname: "web-01" });
    const older = await createTestDetection(tenant.id, agent.id, { timestamp: at(1), meta: { title: "Encoded PowerShell" } });
    const newer = await createTestDetection(tenant.id, agent.id, { timestamp: at(2) });
    await createTestDetection(other.id, (await createTestAgent(other.id)).id, { timestamp: at(3) });

    const page = await loadDetectionFeed(db, tenant.id, everything);

    expect(page.older).toBeNull();
    expect(page.rows).toEqual([
      { id: newer.id, timestamp: at(2), technique: newer.technique, severity: "high", title: null, agentId: agent.id, hostname: "web-01", caseId: null },
      { id: older.id, timestamp: at(1), technique: older.technique, severity: "high", title: "Encoded PowerShell", agentId: agent.id, hostname: "web-01", caseId: null },
    ]);
  });

  it("filters by severity and by detections no case holds yet", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id);
    const case_ = await createTestCase(tenant.id);
    const ungroupedHigh = await createTestDetection(tenant.id, agent.id, { severity: "high" });
    await createTestDetection(tenant.id, agent.id, { severity: "high", caseId: case_.id });
    await createTestDetection(tenant.id, agent.id, { severity: "low" });

    const page = await loadDetectionFeed(db, tenant.id, { severity: "high", ungrouped: true, after: null });

    expect(page.rows.map((row) => row.id)).toEqual([ungroupedHigh.id]);
  });

  it("pages through detections of one moment without skipping or repeating any", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id);
    const created = [];
    for (let i = 0; i < 5; i++) created.push(await createTestDetection(tenant.id, agent.id, { timestamp: at(i < 3 ? 7 : 1) }));

    const seen: string[] = [];
    let filter: FeedFilter | null = everything;
    while (filter) {
      const page = await loadDetectionFeed(db, tenant.id, filter, 2);
      seen.push(...page.rows.map((row) => row.id));
      filter = page.older;
    }

    const expected = [...created].sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime() || (a.id < b.id ? 1 : -1));
    expect(seen).toEqual(expected.map((d) => d.id));
  });

  it("loses no detection when the last one of a page leaves the filter before the next page", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id);
    const case_ = await createTestCase(tenant.id);
    const rows = [];
    for (const minute of [3, 2, 1]) rows.push(await createTestDetection(tenant.id, agent.id, { timestamp: at(minute) }));
    const ungrouped: FeedFilter = { ...everything, ungrouped: true };

    const first = await loadDetectionFeed(db, tenant.id, ungrouped, 1);
    expect(first.rows.map((row) => row.id)).toEqual([rows[0].id]);
    // Grouped into a case between two page loads: it no longer matches the ungrouped view.
    await db.update(detections).set({ caseId: case_.id }).where(eq(detections.id, rows[0].id));
    const second = await loadDetectionFeed(db, tenant.id, first.older ?? everything, 1);

    expect(second.rows.map((row) => row.id)).toEqual([rows[1].id]);
  });

  it("answers an empty page for a page start no detection has", async () => {
    const tenant = await createTestTenant();
    await createTestDetection(tenant.id, (await createTestAgent(tenant.id)).id);

    expect(await loadDetectionFeed(db, tenant.id, { ...everything, after: "no-such-detection" })).toEqual({ rows: [], older: null });
  });
});
