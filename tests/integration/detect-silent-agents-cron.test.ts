import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { agents, cases } from "@/lib/db/schema";
import { cleanDatabase, createTestTenant, createTestAgent } from "../helpers/db";
import { GET } from "@/app/api/cron/detect-silent-agents/route";

function cronRequest() {
  return new NextRequest("http://localhost/api/cron/detect-silent-agents", {
    headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
  });
}

const HOUR_AGO = () => new Date(Date.now() - 60 * 60 * 1000);

describe("GET /api/cron/detect-silent-agents", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
  });

  it("opens one case per silent agent, however many times it runs (#901)", async () => {
    const tenant = await createTestTenant();
    // `createTestAgent` gives every agent a host name, which the case title then carries.
    await createTestAgent(tenant.id, "enroll-named", { hostname: "web-01", lastSeen: HOUR_AGO() });
    await db.insert(agents).values({ tenantId: tenant.id, enrollmentId: "enroll-unnamed", lastSeen: HOUR_AGO() });

    const created: number[] = [];
    for (let run = 0; run < 3; run++) {
      const res = await GET(cronRequest());
      expect(res.status).toBe(200);
      created.push((await res.json()).casesCreated);
    }

    expect(created).toEqual([2, 0, 0]);
    const titles = (await db.select().from(cases).where(eq(cases.tenantId, tenant.id)))
      .map((c) => c.title)
      .sort();
    expect(titles).toHaveLength(2);
    expect(titles.filter((t) => t === "Agent Silent: web-01")).toHaveLength(1);
  });

  it("leaves an agent seen within the last five minutes alone", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "enroll-silent", { lastSeen: new Date(Date.now() - 6 * 60 * 1000) });
    await createTestAgent(tenant.id, "enroll-active", { lastSeen: new Date(Date.now() - 1 * 60 * 1000) });

    const res = await GET(cronRequest());

    expect(await res.json()).toMatchObject({ silentAgents: 1, casesCreated: 1 });
    expect(await db.$count(cases, eq(cases.tenantId, tenant.id))).toBe(1);
  });

  it("opens a new case once the previous one is resolved", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "enroll-named", { hostname: "web-01", lastSeen: HOUR_AGO() });

    await GET(cronRequest());
    await db.update(cases).set({ status: "resolved" }).where(eq(cases.tenantId, tenant.id));
    const res = await GET(cronRequest());

    expect((await res.json()).casesCreated).toBe(1);
    expect(await db.$count(cases, eq(cases.tenantId, tenant.id))).toBe(2);
  });

  it("opens no new case while an analyst is investigating the previous one (#83)", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "enroll-named", { hostname: "web-01", lastSeen: HOUR_AGO() });

    await GET(cronRequest());
    await db.update(cases).set({ status: "investigating" }).where(eq(cases.tenantId, tenant.id));
    for (let run = 0; run < 2; run++) {
      expect((await (await GET(cronRequest())).json()).casesCreated).toBe(0);
    }
    expect(await db.$count(cases, eq(cases.tenantId, tenant.id))).toBe(1);
  });

  it("opens a new case once the previous one is closed as a false positive", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "enroll-named", { hostname: "web-01", lastSeen: HOUR_AGO() });

    await GET(cronRequest());
    await db.update(cases).set({ status: "false_positive" }).where(eq(cases.tenantId, tenant.id));

    expect((await (await GET(cronRequest())).json()).casesCreated).toBe(1);
  });

  it("keeps each tenant's cases apart", async () => {
    const a = await createTestTenant();
    const b = await createTestTenant();
    await createTestAgent(a.id, "enroll-a", { hostname: "web-01", lastSeen: HOUR_AGO() });
    await createTestAgent(b.id, "enroll-b", { hostname: "web-01", lastSeen: HOUR_AGO() });

    expect((await (await GET(cronRequest())).json()).casesCreated).toBe(2);
    expect((await (await GET(cronRequest())).json()).casesCreated).toBe(0);
    expect(await db.$count(cases, eq(cases.tenantId, a.id))).toBe(1);
    expect(await db.$count(cases, eq(cases.tenantId, b.id))).toBe(1);
  });

  it("opens no case while any open case has the agent id in its title (current behavior)", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id, "enroll-named", { hostname: "web-01", lastSeen: HOUR_AGO() });
    await db
      .insert(cases)
      .values({ tenantId: tenant.id, title: `Lateral movement from ${agent.id}`, severity: "low", status: "open" });

    expect((await (await GET(cronRequest())).json()).casesCreated).toBe(0);
  });

  it("counts the open case of enr-10 as the case of enr-1 (current behavior: substring match)", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "enr-10", { hostname: "web-10", lastSeen: HOUR_AGO() });
    const enr1 = await createTestAgent(tenant.id, "enr-1", { hostname: "web-01", lastSeen: new Date() });
    expect((await (await GET(cronRequest())).json()).casesCreated).toBe(1); // enr-10's

    await db.update(agents).set({ lastSeen: HOUR_AGO() }).where(eq(agents.id, enr1.id));
    expect((await (await GET(cronRequest())).json()).casesCreated).toBe(0);
  });
});
