import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { cleanDatabase, createTestCase, createTestTenant, prisma } from "../helpers/db";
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

describe("PATCH /api/cases/[id] (an analyst's verdict)", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });
  afterAll(async () => {
    await cleanDatabase();
    await prisma.$disconnect();
  });

  it("sets the status and audits who changed it from what", async () => {
    const tenant = await createTestTenant();
    const case_ = await createTestCase(tenant.id, { title: "T1003 activity" });

    const res = await patchCase(patch(tenant.id, { status: "resolved" }), { params: { id: case_.id } });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "resolved", changed: true });
    expect((await prisma.case.findUniqueOrThrow({ where: { id: case_.id } })).status).toBe("resolved");
    const audit = await prisma.auditLog.findMany({ where: { tenantId: tenant.id, action: "case.status.change" } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ userId: "analyst-1", resource: `cases/${case_.id}`, details: { from: "open", to: "resolved" } });
  });

  it("writes no audit row when the case already has the status", async () => {
    const tenant = await createTestTenant();
    const case_ = await createTestCase(tenant.id, { status: "investigating" });

    const res = await patchCase(patch(tenant.id, { status: "investigating" }), { params: { id: case_.id } });

    expect(await res.json()).toEqual({ status: "investigating", changed: false });
    expect(await prisma.auditLog.count({ where: { action: "case.status.change" } })).toBe(0);
  });

  it("refuses a status it does not know, and any other field", async () => {
    const tenant = await createTestTenant();
    const case_ = await createTestCase(tenant.id);

    expect((await patchCase(patch(tenant.id, { status: "closed" }), { params: { id: case_.id } })).status).toBe(400);
    expect((await patchCase(patch(tenant.id, { status: "resolved", title: "x" }), { params: { id: case_.id } })).status).toBe(400);
    expect((await prisma.case.findUniqueOrThrow({ where: { id: case_.id } })).status).toBe("open");
  });

  it("answers 404 for another tenant's case and leaves it alone", async () => {
    const owner = await createTestTenant();
    const other = await createTestTenant();
    const case_ = await createTestCase(owner.id);

    const res = await patchCase(patch(other.id, { status: "false_positive" }), { params: { id: case_.id } });

    expect(res.status).toBe(404);
    expect((await prisma.case.findUniqueOrThrow({ where: { id: case_.id } })).status).toBe("open");
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("sets a fleet case's status the same way", async () => {
    const tenant = await createTestTenant();
    const now = new Date();
    const fleetCase = await prisma.fleetCase.create({
      data: { tenantId: tenant.id, severity: "high", agentCount: 2, firstAt: now, lastAt: now },
    });

    const res = await patchFleetCase(patch(tenant.id, { status: "investigating" }), { params: { id: fleetCase.id } });

    expect(await res.json()).toEqual({ status: "investigating", changed: true });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "case.status.change" } });
    expect(audit.resource).toBe(`fleet-cases/${fleetCase.id}`);
  });
});
