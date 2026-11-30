import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { cleanDatabase, createTestCase, createTestTenant } from "../helpers/db";
import { createTenantHeaders } from "../helpers/http";
import { GET as ringHealth } from "@/app/api/rings/[ring]/health/route";
import { GET as checkRingHealth } from "@/app/api/cron/check-ring-health/route";

// Characterization tests for the two places that compute ring health today: the
// per-ring console endpoint and the auto-halt cron. They pin the metrics (5-minute
// silence threshold, 24-hour detection window, a detection in a case or fleet case an
// analyst marked `false_positive` counted as a false positive whatever its severity: #78),
// the health thresholds and the halt side effects, so SV-007 can move both onto one
// `lib/ring-health.ts` without changing an answer.

const MINUTE = 60 * 1000;
const fresh = () => new Date();
const silent = () => new Date(Date.now() - 10 * MINUTE);

/** Creates `count` agents in `ring`, each last seen at `lastSeen()`; returns their ids. */
async function agents(tenantId: string, ring: string, count: number, lastSeen: () => Date) {
  const ids = Array.from({ length: count }, () => randomUUID());
  await db.insert(schema.agents).values(ids.map((id) => ({ id, tenantId, ring, enrollmentId: `e-${id}`, lastSeen: lastSeen() })));
  return ids;
}

type DetectionPlacement = Partial<{ timestamp: Date; caseId: string; fleetCaseId: string }>;

async function detections(tenantId: string, agentId: string, count: number, severity: string, placement: DetectionPlacement = {}) {
  // Some cases create none; an insert needs at least one row.
  if (count === 0) return;
  await db.insert(schema.detections).values(
    Array.from({ length: count }, () => ({
      tenantId,
      agentId,
      severity,
      timestamp: placement.timestamp ?? new Date(),
      caseId: placement.caseId,
      fleetCaseId: placement.fleetCaseId,
      technique: "T1059.001",
      event: { test: "data" },
      meta: { test: "meta" },
    }))
  );
}

/** Creates `count` detections of `agentId` grouped into a case an analyst marked `false_positive`. */
async function analystMarkedFalsePositives(tenantId: string, agentId: string, count: number, severity: string) {
  const verdict = await createTestCase(tenantId, { status: "false_positive" });
  await detections(tenantId, agentId, count, severity, { caseId: verdict.id });
}

/** A fleet case an analyst marked `false_positive`; returns its id. */
async function falsePositiveFleetCase(tenantId: string) {
  const now = new Date();
  const [fleetCase] = await db
    .insert(schema.fleetCases)
    .values({ tenantId, severity: "critical", status: "false_positive", agentCount: 2, firstAt: now, lastAt: now })
    .returning();
  return fleetCase.id;
}

async function release(tenantId: string, ring: string, releaseVersion: number, status: string) {
  const [row] = await db
    .insert(schema.contentReleases)
    .values({
      tenantId,
      ring,
      releaseVersion,
      manifestUrl: `storage://manifests/content-${ring}-v${releaseVersion}.json`,
      manifestSha256: "a".repeat(64),
      status,
      releasedAt: new Date("2026-01-01T00:00:00Z"),
    })
    .returning();
  return row;
}

const casesOf = (tenantId: string) => eq(schema.cases.tenantId, tenantId);
const autoHaltAudit = eq(schema.auditLogs.action, "content.release.auto_halt");

const getHealth = (ring: string, headers: Record<string, string>) =>
  ringHealth(new NextRequest(`http://localhost/api/rings/${ring}/health`, { headers }), { params: { ring } });

const runCron = (authorization = `Bearer ${process.env.CRON_SECRET}`) =>
  checkRingHealth(
    new NextRequest("http://localhost/api/cron/check-ring-health", { headers: { Authorization: authorization } })
  );

afterAll(async () => {
  await cleanDatabase();
});

describe("GET /api/rings/[ring]/health", () => {
  beforeEach(cleanDatabase);

  it("refuses an unknown ring with 400 and the valid rings", async () => {
    const tenant = await createTestTenant();

    const res = await getHealth("canary_9", createTenantHeaders(tenant.id));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Invalid ring",
      validRings: ["canary_0", "canary_1", "canary_2", "prod"],
    });
  });

  it("answers a caller with no tenant context with 401 (SV-004)", async () => {
    const res = await getHealth("prod", {});

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
  });

  it("reports an empty ring as healthy with zero counts and no release", async () => {
    const tenant = await createTestTenant();

    const res = await getHealth("canary_0", createTenantHeaders(tenant.id));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ring: "canary_0",
      totalAgents: 0,
      healthyAgents: 0,
      silentAgents: 0,
      silentRate: 0,
      contentRelease: null,
      recentDetections: 0,
      falsePositives: 0,
      healthStatus: "healthy",
    });
  });

  it("counts the ring's own agents and their last-24h detections, analyst-marked ones as false positives (#78)", async () => {
    const tenant = await createTestTenant();
    const other = await createTestTenant();
    const [a1] = await agents(tenant.id, "canary_1", 2, fresh);
    await agents(tenant.id, "canary_1", 1, silent);
    const [prodAgent] = await agents(tenant.id, "prod", 1, fresh);
    const [otherAgent] = await agents(other.id, "canary_1", 1, silent);
    const openCase = await createTestCase(tenant.id, { status: "open" });
    await detections(tenant.id, a1, 2, "low", { caseId: openCase.id }); // correct, whatever their severity
    await detections(tenant.id, a1, 1, "low"); // not triaged yet
    await analystMarkedFalsePositives(tenant.id, a1, 1, "high");
    await detections(tenant.id, a1, 1, "critical", { fleetCaseId: await falsePositiveFleetCase(tenant.id) });
    const staleVerdict = await createTestCase(tenant.id, { status: "false_positive" });
    const outsideWindow = new Date(Date.now() - 25 * 60 * MINUTE);
    await detections(tenant.id, a1, 1, "high", { timestamp: outsideWindow, caseId: staleVerdict.id });
    await analystMarkedFalsePositives(tenant.id, prodAgent, 4, "high"); // another ring
    await analystMarkedFalsePositives(other.id, otherAgent, 4, "high"); // another tenant
    await release(tenant.id, "canary_1", 1, "active");
    await release(tenant.id, "canary_1", 2, "rolled_back");

    const res = await getHealth("canary_1", createTenantHeaders(tenant.id));

    expect(await res.json()).toEqual({
      ring: "canary_1",
      totalAgents: 3,
      healthyAgents: 2,
      silentAgents: 1,
      silentRate: 0.33,
      contentRelease: { releaseVersion: 2, status: "rolled_back", releasedAt: "2026-01-01T00:00:00.000Z" },
      recentDetections: 5,
      falsePositives: 2,
      healthStatus: "unhealthy",
    });
  });

  it.each([
    // [healthy, silent, silentRate, healthStatus]
    [49, 1, 0.02, "healthy"], // exactly 2% is still healthy
    [29, 1, 0.03, "degraded"],
    [19, 1, 0.05, "degraded"], // exactly 5% is still only degraded
    [18, 1, 0.05, "unhealthy"], // 1/19 shows as 0.05, but the status uses the unrounded rate
  ])("maps %i healthy and %i silent agents to silentRate %f and %s", async (healthy, quiet, rate, status) => {
    const tenant = await createTestTenant();
    await agents(tenant.id, "prod", healthy, fresh);
    await agents(tenant.id, "prod", quiet, silent);

    const body = await (await getHealth("prod", createTenantHeaders(tenant.id))).json();

    expect(body.silentRate).toBe(rate);
    expect(body.healthStatus).toBe(status);
  });
});

describe("GET /api/cron/check-ring-health", () => {
  beforeEach(cleanDatabase);

  it("refuses a call without the cron bearer with 401", async () => {
    const res = await runCron("Bearer wrong");

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });

  it("two overlapping runs halt a regressed ring once (the per-tenant lock): one case, one audit row", async () => {
    const tenant = await createTestTenant();
    await agents(tenant.id, "prod", 1, fresh);
    await agents(tenant.id, "canary_0", 1, fresh);
    await agents(tenant.id, "canary_0", 1, silent);
    await release(tenant.id, "canary_0", 1, "active");

    await Promise.all([runCron(), runCron()]);

    expect(await db.$count(schema.cases, casesOf(tenant.id))).toBe(1);
    expect(await db.$count(schema.auditLogs, and(eq(schema.auditLogs.tenantId, tenant.id), autoHaltAudit))).toBe(1);
  });

  it("checks the three canary rings of every tenant", async () => {
    await createTestTenant();
    await createTestTenant();

    const res = await runCron();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", checked: 6, halted: [] });
  });

  it("halts the latest active release of a ring with too many silent agents, opens a case and audits it", async () => {
    const tenant = await createTestTenant();
    await agents(tenant.id, "prod", 1, fresh);
    await agents(tenant.id, "canary_0", 1, fresh);
    await agents(tenant.id, "canary_0", 1, silent);
    const older = await release(tenant.id, "canary_0", 1, "active");
    const latest = await release(tenant.id, "canary_0", 2, "active");
    const untouched = await release(tenant.id, "canary_1", 1, "active");
    const reason = "Silent agent rate 50.00% exceeds threshold 5%";

    const res = await runCron();

    expect(await res.json()).toEqual({
      status: "ok",
      checked: 3,
      halted: [{ tenantId: tenant.id, ring: "canary_0", reason }],
    });
    const statuses = await db.select({ id: schema.contentReleases.id, status: schema.contentReleases.status }).from(schema.contentReleases);
    expect(Object.fromEntries(statuses.map((r) => [r.id, r.status]))).toEqual({
      [older.id]: "active",
      [latest.id]: "halted",
      [untouched.id]: "active",
    });

    const cases = await db.select().from(schema.cases).where(casesOf(tenant.id));
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({
      title: "Auto-halt: canary_0 deployment regression",
      severity: "high",
      status: "open",
    });
    expect(cases[0].description).toBe(
      "Content release v2 for ring canary_0 was automatically halted due to health regression.\n\n" +
        "Metrics (rates per agent of the ring over the last 24 hours):\n" +
        "- Silent rate: 50.00% (threshold: 5%)\n" +
        "- Analyst-marked false positives: 0.00/agent, 0 over 2 agents (baseline: 0.00/agent, 0 over 1 agents, max increase: 2×; detections not yet triaged are not counted)\n" +
        "- Detection rate: 0.00/agent, 0 over 2 agents (baseline: 0.00/agent, 0 over 1 agents, max drop: 20%)\n\n" +
        `Reason: ${reason}`
    );

    const audit = await db.select().from(schema.auditLogs).where(and(eq(schema.auditLogs.tenantId, tenant.id), autoHaltAudit));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      userId: "system",
      resource: `content_releases/${latest.id}`,
      details: {
        ring: "canary_0",
        releaseVersion: 2,
        reason,
        metrics: {
          canary: { totalAgents: 2, healthyAgents: 1, silentAgents: 1, silentRate: 0.5, detectionCount: 0, falsePositiveCount: 0 },
          baseline: { totalAgents: 1, healthyAgents: 1, silentAgents: 0, silentRate: 0, detectionCount: 0, falsePositiveCount: 0 },
        },
      },
    });
  });

  it("does nothing more on the next run once the ring's only active release is halted", async () => {
    const tenant = await createTestTenant();
    await agents(tenant.id, "prod", 1, fresh);
    await agents(tenant.id, "canary_0", 1, silent);
    await release(tenant.id, "canary_0", 1, "active");

    await runCron();
    const second = await (await runCron()).json();

    expect(second.halted).toEqual([]);
    expect(await db.$count(schema.cases, casesOf(tenant.id))).toBe(1);
  });

  it("halts nothing for a regressed ring with no active release", async () => {
    const tenant = await createTestTenant();
    await agents(tenant.id, "prod", 1, fresh);
    await agents(tenant.id, "canary_0", 1, silent);
    await release(tenant.id, "canary_0", 1, "rolled_back");

    const body = await (await runCron()).json();

    expect(body.halted).toEqual([]);
    expect(await db.$count(schema.cases)).toBe(0);
  });

  it("skips the comparison when prod has no agents", async () => {
    const tenant = await createTestTenant();
    await agents(tenant.id, "canary_0", 3, silent);
    await release(tenant.id, "canary_0", 1, "active");

    const body = await (await runCron()).json();

    expect(body.halted).toEqual([]);
  });

  it.each([
    // [label, prod: [correct, analyst-marked FP], canary: [correct, analyst-marked FP], reason or null]
    ["more than 10 FPs against a baseline of none", [0, 0], [0, 11], "FP rate spike: 11 FPs (baseline: 0)"],
    ["10 FPs against a baseline of none", [0, 0], [0, 10], null],
    ["11 correct low-severity detections against a baseline of none (#78)", [0, 0], [11, 0], null],
    ["more than twice the baseline FP rate", [0, 2], [0, 5], "FP rate increased 2.50× (5.00/agent vs baseline 2.00/agent)"],
    ["exactly twice the baseline FP rate", [0, 3], [0, 6], null],
    ["more than twice the baseline FP rate on fewer than 5 FPs", [0, 1], [0, 4], null],
    ["a detection drop above 20%", [10, 0], [7, 0], "Detection rate dropped 30% (7.00/agent vs baseline 10.00/agent)"],
    ["a detection drop of 20%", [10, 0], [8, 0], null],
  ])("on %s, halts with the expected reason", async (_label, prod, canary, reason) => {
    const tenant = await createTestTenant();
    const [prodAgent] = await agents(tenant.id, "prod", 1, fresh);
    const [canaryAgent] = await agents(tenant.id, "canary_2", 1, fresh);
    await detections(tenant.id, prodAgent, prod[0], "low");
    await analystMarkedFalsePositives(tenant.id, prodAgent, prod[1], "high");
    await detections(tenant.id, canaryAgent, canary[0], "low");
    await analystMarkedFalsePositives(tenant.id, canaryAgent, canary[1], "high");
    await release(tenant.id, "canary_2", 1, "active");

    const body = await (await runCron()).json();

    expect(body.halted).toEqual(reason ? [{ tenantId: tenant.id, ring: "canary_2", reason }] : []);
  });

  it("does not halt a canary with fewer detections than prod but the same rate per agent", async () => {
    const tenant = await createTestTenant();
    for (const prodAgent of await agents(tenant.id, "prod", 10, fresh)) {
      await detections(tenant.id, prodAgent, 3, "low");
    }
    for (const canaryAgent of await agents(tenant.id, "canary_2", 2, fresh)) {
      await detections(tenant.id, canaryAgent, 3, "low");
    }
    await release(tenant.id, "canary_2", 1, "active");

    const body = await (await runCron()).json();

    expect(body.halted).toEqual([]);
  });

  it("halts a canary whose detection rate per agent dropped more than 20% below prod's", async () => {
    const tenant = await createTestTenant();
    for (const prodAgent of await agents(tenant.id, "prod", 10, fresh)) {
      await detections(tenant.id, prodAgent, 3, "low");
    }
    const [quietAgent, canaryAgent] = await agents(tenant.id, "canary_2", 2, fresh);
    await detections(tenant.id, quietAgent, 1, "low");
    await detections(tenant.id, canaryAgent, 3, "low");
    await release(tenant.id, "canary_2", 1, "active");

    const body = await (await runCron()).json();

    expect(body.halted).toEqual([
      { tenantId: tenant.id, ring: "canary_2", reason: "Detection rate dropped 33% (2.00/agent vs baseline 3.00/agent)" },
    ]);
  });
});

describe("the ring-health canary gate judges false positives by analyst verdict (#78)", () => {
  beforeEach(cleanDatabase);

  /** A tenant with one fresh canary_0 agent serving release 1 and one fresh prod agent. */
  async function canaryAndProd() {
    const tenant = await createTestTenant();
    const [canaryAgent] = await agents(tenant.id, "canary_0", 1, fresh);
    const [prodAgent] = await agents(tenant.id, "prod", 1, fresh);
    await release(tenant.id, "canary_0", 1, "active");
    return { tenant, canaryAgent, prodAgent };
  }

  /** `count` detections of `agentId` grouped into a fresh case of `status`. */
  async function inCase(tenantId: string, agentId: string, count: number, severity: string, status: string) {
    const grouped = await createTestCase(tenantId, { status });
    await detections(tenantId, agentId, count, severity, { caseId: grouped.id });
  }

  it("does not halt a canary whose correct low-severity detections outnumber the FP spike threshold", async () => {
    const { tenant, canaryAgent } = await canaryAndProd();
    await inCase(tenant.id, canaryAgent, 8, "low", "open");
    await inCase(tenant.id, canaryAgent, 4, "low", "resolved");
    await detections(tenant.id, canaryAgent, 3, "low");

    const body = await (await runCron()).json();

    expect(body.halted).toEqual([]);
    expect(await db.query.contentReleases.findFirst({ where: eq(schema.contentReleases.tenantId, tenant.id) })).toMatchObject({ status: "active" });
  });

  it("halts a canary whose analyst-marked false positives spike, whatever their severity", async () => {
    const { tenant, canaryAgent } = await canaryAndProd();
    await analystMarkedFalsePositives(tenant.id, canaryAgent, 6, "high");
    await detections(tenant.id, canaryAgent, 5, "critical", { fleetCaseId: await falsePositiveFleetCase(tenant.id) });

    const body = await (await runCron()).json();

    expect(body.halted).toEqual([{ tenantId: tenant.id, ring: "canary_0", reason: "FP rate spike: 11 FPs (baseline: 0)" }]);
    const [audit] = await db.select().from(schema.auditLogs).where(autoHaltAudit);
    expect(audit).toBeDefined();
    const { metrics } = audit.details as { metrics: { canary: { falsePositiveCount: number }; baseline: { falsePositiveCount: number } } };
    expect(metrics.canary.falsePositiveCount).toBe(11);
    expect(metrics.baseline.falsePositiveCount).toBe(0);
  });

  it("compares the canary's analyst-marked false positives with prod's, not its low-severity ones", async () => {
    const { tenant, canaryAgent, prodAgent } = await canaryAndProd();
    await analystMarkedFalsePositives(tenant.id, prodAgent, 2, "medium");
    await inCase(tenant.id, prodAgent, 20, "low", "resolved");
    await analystMarkedFalsePositives(tenant.id, canaryAgent, 6, "high");
    await inCase(tenant.id, canaryAgent, 18, "low", "resolved");

    const body = await (await runCron()).json();

    expect(body.halted).toEqual([
      { tenantId: tenant.id, ring: "canary_0", reason: "FP rate increased 3.00× (6.00/agent vs baseline 2.00/agent)" },
    ]);
  });

  it("counts on the ring's health a detection in a case or fleet case marked false_positive, and no correct low-severity one", async () => {
    const { tenant, canaryAgent } = await canaryAndProd();
    await inCase(tenant.id, canaryAgent, 3, "low", "open");
    await detections(tenant.id, canaryAgent, 1, "low");
    await analystMarkedFalsePositives(tenant.id, canaryAgent, 1, "high");
    await detections(tenant.id, canaryAgent, 1, "critical", { fleetCaseId: await falsePositiveFleetCase(tenant.id) });

    const body = await (await getHealth("canary_0", createTenantHeaders(tenant.id))).json();

    expect(body.recentDetections).toBe(6);
    expect(body.falsePositives).toBe(2);
  });
});
