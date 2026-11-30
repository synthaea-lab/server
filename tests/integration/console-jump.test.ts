import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { agents } from "@/lib/db/schema";
import { cleanDatabase, createTestAgent, createTestCase, createTestTenant } from "../helpers/db";
import { createTenantHeaders } from "../helpers/http";
import { GET } from "@/app/api/console/jump/route";

const jump = async (tenantId: string, q: string) => {
  const res = await GET(new NextRequest(`http://localhost/api/console/jump?q=${encodeURIComponent(q)}`, { headers: createTenantHeaders(tenantId) }));
  return { status: res.status, body: await res.json() };
};

describe("GET /api/console/jump (the command bar)", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });
  afterAll(async () => {
    await cleanDatabase();
  });

  it("finds a tenant's host and case by a part of their name, whatever the case", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id);
    await db.update(agents).set({ hostname: "FIN-WS-114" }).where(eq(agents.id, agent.id));
    const case_ = await createTestCase(tenant.id, { title: "Credential dumping on fin-ws-114" });

    const { status, body } = await jump(tenant.id, "fin-ws");

    expect(status).toBe(200);
    expect(body.targets).toEqual([
      { kind: "host", label: "FIN-WS-114", detail: agent.ring, href: `/console/hosts/${agent.id}` },
      expect.objectContaining({ kind: "case", href: `/console/cases/${case_.id}` }),
    ]);
  });

  it("never answers with another tenant's records, and answers nothing without a query", async () => {
    const owner = await createTestTenant();
    const other = await createTestTenant();
    await createTestCase(owner.id, { title: "secret incident" });

    expect((await jump(other.id, "secret")).body.targets).toEqual([]);
    expect((await jump(owner.id, "  ")).body.targets).toEqual([]);
  });
});
