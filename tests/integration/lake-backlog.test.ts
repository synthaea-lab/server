import { beforeEach, describe, expect, it } from "vitest";
import { cleanDatabase, createTestAgent, createTestTenant } from "../helpers/db";
import { db } from "@/lib/db";
import { cases } from "@/lib/db/schema";
import { loadLakeBacklog } from "@/lib/lake/backlog";
import { LAKE_BACKLOG_CASE_TITLE, hasActiveLakeBacklogCase } from "@/lib/lake/backlog-case";
import { enqueueLakeBatch } from "@/lib/lake/writer";

const NOW = new Date(Date.UTC(2026, 10, 9, 12, 0, 0));
const ev = (n: number) => ({ type: "exec", meta: { timestamp_ns: (NOW.getTime() + n) * 1_000_000 }, image_path: `/bin/${n}` });

describe("lake backlog against Postgres", () => {
  beforeEach(cleanDatabase);

  it("counts only the asking tenant's queue", async () => {
    const a = await createTestTenant();
    const b = await createTestTenant();
    const agentA = await createTestAgent(a.id);
    const agentB = await createTestAgent(b.id);
    await enqueueLakeBatch(db, { tenantId: a.id, agentId: agentA.id, events: [ev(1), ev(2)], receivedAt: new Date(NOW.getTime() - 600_000) });
    await enqueueLakeBatch(db, { tenantId: a.id, agentId: agentA.id, events: [ev(3)], receivedAt: new Date(NOW.getTime() - 60_000) });
    await enqueueLakeBatch(db, { tenantId: b.id, agentId: agentB.id, events: [ev(4)], receivedAt: new Date(NOW.getTime() - 5_000) });

    expect(await loadLakeBacklog(db, a.id, NOW)).toEqual({ batches: 2, events: 3, oldestAgeMs: 600_000 });
    expect(await loadLakeBacklog(db, b.id, NOW)).toEqual({ batches: 1, events: 1, oldestAgeMs: 5_000 });
  });

  it("is empty for a tenant with nothing queued", async () => {
    const t = await createTestTenant();

    expect(await loadLakeBacklog(db, t.id, NOW)).toEqual({ batches: 0, events: 0, oldestAgeMs: null });
  });

  it("never reports a negative age when the clock was set back", async () => {
    const t = await createTestTenant();
    const agent = await createTestAgent(t.id);
    await enqueueLakeBatch(db, { tenantId: t.id, agentId: agent.id, events: [ev(1)], receivedAt: new Date(NOW.getTime() + 5_000) });

    expect((await loadLakeBacklog(db, t.id, NOW)).oldestAgeMs).toBe(0);
  });
});

describe("hasActiveLakeBacklogCase", () => {
  beforeEach(cleanDatabase);

  const openCase = (tenantId: string, status: string, title = LAKE_BACKLOG_CASE_TITLE) =>
    db.insert(cases).values({ tenantId, title, severity: "high", status });

  it("counts an open or investigating lake-backlog case of that tenant", async () => {
    const open = await createTestTenant();
    const investigating = await createTestTenant();
    await openCase(open.id, "open");
    await openCase(investigating.id, "investigating");

    expect(await hasActiveLakeBacklogCase(db, open.id)).toBe(true);
    expect(await hasActiveLakeBacklogCase(db, investigating.id)).toBe(true);
  });

  it("does not count a resolved case, another title, or another tenant's case", async () => {
    const t = await createTestTenant();
    const other = await createTestTenant();
    await openCase(t.id, "resolved");
    await openCase(t.id, "open", "Something else");
    await openCase(other.id, "open");

    expect(await hasActiveLakeBacklogCase(db, t.id)).toBe(false);
  });
});
