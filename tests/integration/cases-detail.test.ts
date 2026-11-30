import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import {
  cleanDatabase,
  createTestTenant,
  createTestAgent,
  createTestCase,
  createTestDetection,
  createTestCaseNarrative,
} from "../helpers/db";
import { db } from "@/lib/db";
import { detections } from "@/lib/db/schema";
import { createTenantHeaders } from "../helpers/http";
import { GET } from "@/app/api/cases/[id]/route";

/**
 * How far a staleness test puts `generatedAt` from the detection writes it is compared to. With
 * `new Date()` the two can fall in the same millisecond: the write stamps `Detection.updatedAt` with
 * sub-millisecond precision, PostgreSQL rounds it to the millisecond of `timestamp(3)` (up as often
 * as down), and `new Date()` truncates. The "not stale" test then saw `updatedAt` 1 ms after a
 * `generatedAt` taken later, and failed about one run in three on a fast local database.
 */
const NARRATIVE_CLOCK_MARGIN_MS = 1_000;

async function storedDetection(id: string) {
  const detection = await db.query.detections.findFirst({ where: eq(detections.id, id) });
  if (!detection) throw new Error(`detection ${id} is not stored`);
  return detection;
}

function request(tenantId: string) {
  return new NextRequest("http://localhost/api/cases/x", {
    headers: createTenantHeaders(tenantId),
  });
}

describe("GET /api/cases/[id]", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
  });

  it("returns the damage manifest of a ransomware case, read from the detection's further events", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id);
    const case_ = await createTestCase(tenant.id, { title: "T1486 activity" });
    const rename = (from: string, to: string, ns: number) => ({
      type: "file_rename",
      meta: { pid: 9, timestamp_ns: ns },
      old_path: from,
      new_path: to,
    });
    await createTestDetection(tenant.id, agent.id, {
      caseId: case_.id,
      technique: "T1486",
      event: rename("/home/u/b.docx", "/home/u/b.docx.locked", 2_000_000_000),
      meta: { additional_events: [rename("/home/u/a.docx", "/home/u/a.docx.locked", 1_000_000_000)] },
    });
    await createTestDetection(tenant.id, agent.id, { caseId: case_.id, technique: "T1059.001" });

    const body = await (await GET(request(tenant.id), { params: { id: case_.id } })).json();

    expect(body.damageManifest.truncated).toBe(false);
    expect(body.damageManifest.files.map((f: { path: string }) => f.path)).toEqual([
      "/home/u/a.docx",
      "/home/u/b.docx",
    ]);
  });

  it("returns an empty damage manifest for a case that is not ransomware", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id);
    const case_ = await createTestCase(tenant.id);
    await createTestDetection(tenant.id, agent.id, { caseId: case_.id });
    const body = await (await GET(request(tenant.id), { params: { id: case_.id } })).json();
    expect(body.damageManifest).toEqual({ files: [], truncated: false });
  });

  it("returns the case with its grouped detections", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id);
    const case_ = await createTestCase(tenant.id, { title: "T1059.001 activity" });
    await createTestDetection(tenant.id, agent.id, { caseId: case_.id });
    await createTestDetection(tenant.id, agent.id, { caseId: case_.id });
    await createTestDetection(tenant.id, agent.id, { caseId: null }); // ungrouped, excluded

    const res = await GET(request(tenant.id), { params: { id: case_.id } });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.case.id).toBe(case_.id);
    expect(body.detections).toHaveLength(2);
  });

  it("returns narrative: null when no narrative has been generated", async () => {
    const tenant = await createTestTenant();
    const case_ = await createTestCase(tenant.id);

    const res = await GET(request(tenant.id), { params: { id: case_.id } });
    const body = await res.json();

    expect(body.narrative).toBeNull();
  });

  it("marks the narrative stale when a newer detection was attached after generation", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id);
    const case_ = await createTestCase(tenant.id);
    const oldGeneratedAt = new Date(Date.now() - 60_000);
    await createTestCaseNarrative(tenant.id, case_.id, { generatedAt: oldGeneratedAt });
    await createTestDetection(tenant.id, agent.id, { caseId: case_.id });

    const res = await GET(request(tenant.id), { params: { id: case_.id } });
    const body = await res.json();

    expect(body.narrative.stale).toBe(true);
  });

  it("marks the narrative stale when an older detection is grouped into the case after generation", async () => {
    // Regression test: the cron sweep (group-detections) can attach an
    // already-ingested, already-old detection to a case well after a
    // narrative was generated for it. Staleness must key off when the
    // detection last changed (updatedAt, bumped by that grouping update),
    // not when it was first ingested (createdAt) — otherwise a narrative
    // silently omits evidence it was never shown.
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id);
    const case_ = await createTestCase(tenant.id);

    // Explicit times, far apart (review, Sollykhan): the detection was ingested and last changed a
    // minute ago, the narrative was generated 30 s ago, and only the grouping write below may move
    // `updatedAt` past it. With `generatedAt` near the detection's own write, the test passed
    // whether or not grouping bumped `updatedAt`, and whether staleness read `updatedAt` or
    // `createdAt`.
    const now = Date.now();
    const ingestedAt = new Date(now - 60_000);
    const generatedAt = new Date(now - 30_000);

    // Detection exists, ungrouped, before the narrative is generated.
    const detection = await createTestDetection(tenant.id, agent.id, { caseId: null });
    await db.update(detections).set({ createdAt: ingestedAt, updatedAt: ingestedAt }).where(eq(detections.id, detection.id));
    await createTestCaseNarrative(tenant.id, case_.id, { generatedAt });
    const beforeGrouping = await storedDetection(detection.id);
    expect(beforeGrouping.updatedAt.getTime()).toBeLessThan(generatedAt.getTime());

    // Only grouped into the case afterwards, e.g. by the cron sweep.
    await db.update(detections).set({ caseId: case_.id }).where(eq(detections.id, detection.id));
    const afterGrouping = await storedDetection(detection.id);
    expect(afterGrouping.updatedAt.getTime()).toBeGreaterThan(generatedAt.getTime());

    const res = await GET(request(tenant.id), { params: { id: case_.id } });
    const body = await res.json();

    expect(body.narrative.stale).toBe(true);
  });

  it("does not mark the narrative stale when no detection changed after generation", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id);
    const case_ = await createTestCase(tenant.id);
    await createTestDetection(tenant.id, agent.id, { caseId: case_.id });

    // A second ahead, not `new Date()`: see NARRATIVE_CLOCK_MARGIN_MS.
    await createTestCaseNarrative(tenant.id, case_.id, {
      generatedAt: new Date(Date.now() + NARRATIVE_CLOCK_MARGIN_MS),
    });

    const res = await GET(request(tenant.id), { params: { id: case_.id } });
    const body = await res.json();

    expect(body.narrative.stale).toBe(false);
  });

  it("returns the latest narrative with its citations", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id);
    const case_ = await createTestCase(tenant.id);
    const detection = await createTestDetection(tenant.id, agent.id, { caseId: case_.id });
    const citations = [{ detectionId: detection.id, claim: "ran a payload" }];
    await createTestCaseNarrative(tenant.id, case_.id, {
      narrative: "Older.",
      generatedAt: new Date(Date.now() + 60_000),
    });
    await createTestCaseNarrative(tenant.id, case_.id, {
      narrative: "Latest.",
      citations,
      generatedAt: new Date(Date.now() + 120_000),
    });

    const res = await GET(request(tenant.id), { params: { id: case_.id } });
    const body = await res.json();

    expect(body.narrative).toMatchObject({ narrative: "Latest.", citations, stale: false });
  });

  it("returns 404 for a case belonging to another tenant", async () => {
    const tenant1 = await createTestTenant("Tenant 1");
    const tenant2 = await createTestTenant("Tenant 2");
    const case_ = await createTestCase(tenant2.id);

    const res = await GET(request(tenant1.id), { params: { id: case_.id } });

    expect(res.status).toBe(404);
  });
});
