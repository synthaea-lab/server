import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { auditLogs, cases, fleetCases } from "@/lib/db/schema";
import { cleanDatabase, createTestCase, createTestTenant } from "../helpers/db";
import { createTenantHeaders } from "../helpers/http";
import { PATCH as patchCase } from "@/app/api/cases/[id]/route";
import { PATCH as patchFleetCase } from "@/app/api/fleet-cases/[id]/route";

function patch(tenantId: string, body: unknown, userId = "analyst-1") {
  return new NextRequest("http://localhost/api/cases/x", {
    method: "PATCH",
    headers: createTenantHeaders(tenantId, userId),
    body: JSON.stringify(body),
  });
}

async function caseStatus(id: string): Promise<string> {
  const [row] = await db.select({ status: cases.status }).from(cases).where(eq(cases.id, id));
  if (!row) throw new Error(`no case ${id}`);
  return row.status;
}

const STATUS_CHANGE = eq(auditLogs.action, "case.status.change");

describe("PATCH /api/cases/[id] (an analyst's verdict)", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });
  afterAll(async () => {
    await cleanDatabase();
  });

  it("sets the status and audits who changed it from what", async () => {
    const tenant = await createTestTenant();
    const case_ = await createTestCase(tenant.id, { title: "T1003 activity" });

    const res = await patchCase(patch(tenant.id, { status: "resolved" }), { params: { id: case_.id } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "resolved", changed: true });
    expect(await caseStatus(case_.id)).toBe("resolved");
    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.tenantId, tenant.id), STATUS_CHANGE));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ userId: "analyst-1", resource: `cases/${case_.id}`, details: { from: "open", to: "resolved" } });
  });

  it("writes no audit row when the case already has the status", async () => {
    const tenant = await createTestTenant();
    const case_ = await createTestCase(tenant.id, { status: "investigating" });

    const res = await patchCase(patch(tenant.id, { status: "investigating" }), { params: { id: case_.id } });

    expect(await res.json()).toEqual({ status: "investigating", changed: false });
    expect(await db.$count(auditLogs, STATUS_CHANGE)).toBe(0);
  });

  it("refuses a status it does not know, and any other field", async () => {
    const tenant = await createTestTenant();
    const case_ = await createTestCase(tenant.id);

    expect((await patchCase(patch(tenant.id, { status: "closed" }), { params: { id: case_.id } })).status).toBe(400);
    expect((await patchCase(patch(tenant.id, { status: "resolved", title: "x" }), { params: { id: case_.id } })).status).toBe(400);
    expect(await caseStatus(case_.id)).toBe("open");
  });

  it("answers 404 for another tenant's case and leaves it alone", async () => {
    const owner = await createTestTenant();
    const other = await createTestTenant();
    const case_ = await createTestCase(owner.id);

    const res = await patchCase(patch(other.id, { status: "false_positive" }), { params: { id: case_.id } });

    expect(res.status).toBe(404);
    expect(await caseStatus(case_.id)).toBe("open");
    expect(await db.$count(auditLogs)).toBe(0);
  });

  it("sets a fleet case's status the same way", async () => {
    const tenant = await createTestTenant();
    const now = new Date();
    const [fleetCase] = await db
      .insert(fleetCases)
      .values({ tenantId: tenant.id, severity: "high", agentCount: 2, firstAt: now, lastAt: now })
      .returning();

    const res = await patchFleetCase(patch(tenant.id, { status: "investigating" }), { params: { id: fleetCase.id } });

    expect(await res.json()).toEqual({ status: "investigating", changed: true });
    const audit = await db.query.auditLogs.findFirst({ where: STATUS_CHANGE });
    expect(audit?.resource).toBe(`fleet-cases/${fleetCase.id}`);
  });
});
