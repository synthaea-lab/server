import { NextRequest, NextResponse } from "next/server";
import { analystMarkedFalsePositive } from "@/lib/cases/detection-verdict";
import { verifyCronRequest } from "@/lib/access/cron-auth";
import { prisma } from "@/lib/prisma";
import { CANARY_RINGS } from "@/lib/content/rings";
import { recordAudit } from "@/lib/audit";
import {
  MAX_DETECTION_RATE_DROP,
  MAX_FALSE_POSITIVE_RATE_INCREASE,
  MAX_SILENT_RATE,
  detectRegression,
  perAgent,
  perAgentRate,
  type RingMetrics,
} from "@/lib/content/ring-regression";

const SILENCE_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes

/**
 * GET /api/cron/check-ring-health
 * Cron endpoint: Check all canary ring health and auto-halt on regression
 *
 * Authentication: Bearer token (CRON_SECRET)
 * Runs every 5 minutes via external cron scheduler
 *
 * Flow:
 * 1. For each tenant + ring combination:
 * 2. Calculate health metrics: silent rate, FP and detection rates per agent
 * 3. Compare against baseline (prod ring metrics)
 * 4. If regression detected → auto-halt content release
 * 5. Create case for SOC notification
 *
 * Response: { checked: number, halted: Array<{tenant, ring, reason}> }
 */
export async function GET(req: NextRequest) {
  try {
    // SECURITY: fails closed when CRON_SECRET is unset, constant-time compare.
    const denied = await verifyCronRequest(req);
    if (denied) {
      return denied;
    }

    const halted: Array<{ tenantId: string; ring: string; reason: string }> = [];
    let checked = 0;

    // Get all tenants
    const tenants = await prisma.tenant.findMany({
      select: { id: true, name: true },
    });

    for (const tenant of tenants) {
      // Calculate prod ring baseline metrics
      const prodMetrics = await calculateRingMetrics(tenant.id, "prod");

      // Check each canary ring
      for (const ring of CANARY_RINGS) {
        checked++;

        // Calculate canary ring metrics
        const canaryMetrics = await calculateRingMetrics(tenant.id, ring);

        // Check for regression
        const regression = detectRegression(canaryMetrics, prodMetrics);

        if (regression && (await haltActiveRelease(tenant, ring, { canary: canaryMetrics, baseline: prodMetrics }, regression))) {
          halted.push({ tenantId: tenant.id, ring, reason: regression });
        }
      }
    }

    return NextResponse.json({
      status: "ok",
      checked,
      halted,
    });
  } catch (error) {
    console.error("Ring health check error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

/**
 * Calculate health metrics for a ring
 */
async function calculateRingMetrics(tenantId: string, ring: string): Promise<RingMetrics> {
  // Count agents in ring
  const totalAgents = await prisma.agent.count({
    where: { tenantId, ring },
  });

  if (totalAgents === 0) {
    return {
      totalAgents: 0,
      healthyAgents: 0,
      silentAgents: 0,
      silentRate: 0,
      detectionCount: 0,
      falsePositiveCount: 0,
    };
  }

  // Count healthy agents (heartbeat within last 5 minutes)
  const healthyThreshold = new Date(Date.now() - SILENCE_THRESHOLD_MS);
  const healthyAgents = await prisma.agent.count({
    where: {
      tenantId,
      ring,
      lastSeen: { gte: healthyThreshold },
    },
  });

  const silentAgents = totalAgents - healthyAgents;
  const silentRate = totalAgents > 0 ? silentAgents / totalAgents : 0;

  // Get agents in this ring
  const agents = await prisma.agent.findMany({
    where: { tenantId, ring },
    select: { id: true },
  });
  const agentIds = agents.map((a) => a.id);

  // Count recent detections (last 24 hours)
  const recentThreshold = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const detectionCount = await prisma.detection.count({
    where: {
      tenantId,
      agentId: { in: agentIds },
      timestamp: { gte: recentThreshold },
    },
  });

  const falsePositiveCount = await prisma.detection.count({
    where: {
      tenantId,
      agentId: { in: agentIds },
      timestamp: { gte: recentThreshold },
      ...analystMarkedFalsePositive,
    },
  });

  return {
    totalAgents,
    healthyAgents,
    silentAgents,
    silentRate,
    detectionCount,
    falsePositiveCount,
  };
}

/** The SOC case's account of an auto-halt; called only for rings with agents (a regression). */
function haltCaseDescription(
  releaseVersion: number,
  ring: string,
  { canary, baseline }: RingComparison,
  reason: string
): string {
  const falsePositiveRate = (metrics: RingMetrics) => perAgent(perAgentRate(metrics.falsePositiveCount, metrics));
  const detectionRate = (metrics: RingMetrics) => perAgent(perAgentRate(metrics.detectionCount, metrics));
  return (
    `Content release v${releaseVersion} for ring ${ring} was automatically halted due to health regression.\n\n` +
    "Metrics (rates per agent of the ring over the last 24 hours):\n" +
    `- Silent rate: ${(canary.silentRate * 100).toFixed(2)}% (threshold: ${(MAX_SILENT_RATE * 100).toFixed(0)}%)\n` +
    `- Analyst-marked false positives: ${falsePositiveRate(canary)}, ${canary.falsePositiveCount} over ${canary.totalAgents} agents ` +
    `(baseline: ${falsePositiveRate(baseline)}, ${baseline.falsePositiveCount} over ${baseline.totalAgents} agents, ` +
    `max increase: ${MAX_FALSE_POSITIVE_RATE_INCREASE}×; detections not yet triaged are not counted)\n` +
    `- Detection rate: ${detectionRate(canary)}, ${canary.detectionCount} over ${canary.totalAgents} agents ` +
    `(baseline: ${detectionRate(baseline)}, ${baseline.detectionCount} over ${baseline.totalAgents} agents, ` +
    `max drop: ${(MAX_DETECTION_RATE_DROP * 100).toFixed(0)}%)\n\n` +
    `Reason: ${reason}`
  );
}

type RingComparison = { canary: RingMetrics; baseline: RingMetrics };

/**
 * Halts the ring's latest active release, opens a SOC case and audits it, in one transaction:
 * the halt never lands without its case and its audit row. Returns false, doing nothing, when the
 * ring has no active release, or when it stopped being active since it was read: an admin's halt
 * or rollback in between (overlapping runs of this cron are already kept apart by the per-tenant
 * lock). The update is conditional on the release still being active, so no second case opens.
 */
async function haltActiveRelease(
  tenant: { id: string; name: string },
  ring: string,
  metrics: RingComparison,
  reason: string
): Promise<boolean> {
  const release = await prisma.contentRelease.findFirst({
    where: { tenantId: tenant.id, ring, status: "active" },
    orderBy: { releaseVersion: "desc" },
  });
  if (!release) return false;

  const halted = await prisma.$transaction(async (tx) => {
    const { count } = await tx.contentRelease.updateMany({ where: { id: release.id, status: "active" }, data: { status: "halted" } });
    if (count === 0) return false;
    await tx.case.create({
      data: {
        tenantId: tenant.id,
        title: `Auto-halt: ${ring} deployment regression`,
        description: haltCaseDescription(release.releaseVersion, ring, metrics, reason),
        severity: "high",
        status: "open",
      },
    });
    await recordAudit(tx, {
      tenantId: tenant.id,
      userId: "system",
      action: "content.release.auto_halt",
      resource: `content_releases/${release.id}`,
      details: { ring, releaseVersion: release.releaseVersion, reason, metrics },
    });
    return true;
  });
  if (halted) console.log(`Auto-halted: tenant=${tenant.name}, ring=${ring}, reason=${reason}`);
  return halted;
}
