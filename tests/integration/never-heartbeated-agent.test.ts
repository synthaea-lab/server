import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { agents, cases } from "@/lib/db/schema";
import { loadFleetAgent } from "@/lib/fleet/fleet";
import { loadRingActivity } from "@/lib/fleet/ring-health";
import { enrollAgent } from "@/lib/ingest/agent-enrollment";
import { markAgentSeen } from "@/lib/ingest/last-seen";
import { cleanDatabase, createTestTenant } from "../helpers/db";
import { createTenantHeaders } from "../helpers/http";
import { cronRequest } from "../helpers/requests";
import { GET as detectSilentAgents } from "@/app/api/cron/detect-silent-agents/route";
import { GET as listRingAgents } from "@/app/api/rings/[ring]/agents/route";

const SIX_MINUTES = 6 * 60 * 1000;

/** A freshly enrolled agent, and what the server then says about it. */
async function enrolled() {
  const tenant = await createTestTenant();
  const { id, ring } = await enrollAgent(db, { tenantId: tenant.id, userId: "admin-1", enrollmentId: "enr-new", hostname: "web-01" });
  const listed = async (status: "healthy" | "silent") => {
    const res = await listRingAgents(
      new NextRequest(`http://localhost/api/rings/${ring}/agents?status=${status}`, { headers: createTenantHeaders(tenant.id) }),
      { params: { ring } }
    );
    return (await res.json()).count as number;
  };
  const silentAgents = async () => (await (await detectSilentAgents(cronRequest("/api/cron/detect-silent-agents"))).json()).silentAgents;
  const view = () => loadFleetAgent(db, tenant.id, id);
  const healthyInRing = async () => (await loadRingActivity(db, tenant.id, ring as Parameters<typeof loadRingActivity>[2], new Date())).healthyAgents;
  /** Moves the enrollment back, as if `ms` had passed with no heartbeat. */
  const enrolledAgo = (ms: number) => db.update(agents).set({ createdAt: new Date(Date.now() - ms) }).where(eq(agents.id, id));
  return { tenantId: tenant.id, id, listed, silentAgents, view, healthyInRing, enrolledAgo };
}

describe("an enrolled agent that has never sent a heartbeat", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });
  afterAll(async () => {
    await cleanDatabase();
  });

  it("shows no heartbeat time and is not counted silent just after enrolling", async () => {
    const host = await enrolled();

    expect(await host.view()).toMatchObject({ lastSeen: null, status: "no_beacon" });
    expect(await host.silentAgents()).toBe(0);
    expect(await host.healthyInRing()).toBe(1);
    expect(await host.listed("healthy")).toBe(1);
    expect(await host.listed("silent")).toBe(0);
  });

  it("is silent once five minutes pass without one, and its case says it never reported", async () => {
    const host = await enrolled();
    await host.enrolledAgo(SIX_MINUTES);

    expect(await host.view()).toMatchObject({ lastSeen: null, status: "silent" });
    expect(await host.silentAgents()).toBe(1);
    expect(await host.healthyInRing()).toBe(0);
    expect(await host.listed("healthy")).toBe(0);
    expect(await host.listed("silent")).toBe(1);
    const [opened] = await db.select().from(cases).where(eq(cases.tenantId, host.tenantId));
    expect(opened.description).toContain("Last seen: never (enrolled ");
  });

  it("takes the time of its first heartbeat", async () => {
    const host = await enrolled();
    await host.enrolledAgo(SIX_MINUTES);
    const at = new Date();

    await markAgentSeen(db, host.id, at);

    expect(await host.view()).toMatchObject({ lastSeen: at.toISOString(), status: "no_beacon" });
    expect(await host.silentAgents()).toBe(0);
  });
});
