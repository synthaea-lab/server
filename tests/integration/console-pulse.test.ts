import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { cleanDatabase, createTestAgent, createTestDetection, createTestTenant, prisma } from "../helpers/db";
import { createTenantHeaders } from "../helpers/http";
import { GET } from "@/app/api/console/pulse/route";

const pulse = async (tenantId: string) => {
  const res = await GET(new NextRequest("http://localhost/api/console/pulse", { headers: createTenantHeaders(tenantId) }));
  return ((await res.json()) as { pulse: string }).pulse;
};

describe("GET /api/console/pulse (what the live pages poll)", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });
  afterAll(async () => {
    await cleanDatabase();
    await prisma.$disconnect();
  });

  it("stays the same while nothing changes, and moves when a detection arrives or a case changes", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id);
    const quiet = await pulse(tenant.id);
    expect(await pulse(tenant.id)).toBe(quiet);

    const detection = await createTestDetection(tenant.id, agent.id);
    const afterDetection = await pulse(tenant.id);
    expect(afterDetection).not.toBe(quiet);

    const case_ = await prisma.case.create({ data: { tenantId: tenant.id, title: "x", severity: "high", status: "open" } });
    await prisma.detection.update({ where: { id: detection.id }, data: { caseId: case_.id } });
    expect(await pulse(tenant.id)).not.toBe(afterDetection);
  });

  it("does not move for another tenant's activity", async () => {
    const mine = await createTestTenant();
    const other = await createTestTenant();
    const before = await pulse(mine.id);
    await createTestDetection(other.id, (await createTestAgent(other.id)).id);
    expect(await pulse(mine.id)).toBe(before);
  });
});
