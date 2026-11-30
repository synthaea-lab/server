import type { PrismaClient } from "@prisma/client";
import { analystMarkedFalsePositive } from "@/lib/cases/detection-verdict";
import { MAX_SILENT_RATE } from "@/lib/content/ring-regression";
import type { Ring } from "@/lib/content/rings";
import { SILENCE_THRESHOLD_MS } from "@/lib/fleet/health";

/** The window a ring's detections and false positives are counted over. */
export const DETECTION_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Above this share of silent agents a ring is `degraded`; above `MAX_SILENT_RATE`, the halt criterion, `unhealthy`. */
export const DEGRADED_SILENT_RATE = 0.02;

export type RingHealthStatus = "healthy" | "degraded" | "unhealthy";

/** What a ring's agents did lately: how many heartbeat, and their detections over the window. */
export type RingActivity = {
  totalAgents: number;
  healthyAgents: number;
  recentDetections: number;
  falsePositives: number;
};

export type RingHealthSummary = { silentAgents: number; silentRate: number; healthStatus: RingHealthStatus };

/**
 * How silent a ring is: its silent agents, their share rounded to two decimals, and the status
 * that share gives (judged on the exact share, not the rounded one). An empty ring is healthy. Pure.
 */
export function ringHealthSummary({ totalAgents, healthyAgents }: Pick<RingActivity, "totalAgents" | "healthyAgents">): RingHealthSummary {
  const silentAgents = totalAgents - healthyAgents;
  const silentRate = totalAgents > 0 ? silentAgents / totalAgents : 0;
  return {
    silentAgents,
    silentRate: Math.round(silentRate * 100) / 100,
    healthStatus: ringHealthStatus(silentRate),
  };
}

function ringHealthStatus(silentRate: number): RingHealthStatus {
  if (silentRate > MAX_SILENT_RATE) return "unhealthy";
  if (silentRate > DEGRADED_SILENT_RATE) return "degraded";
  return "healthy";
}

/**
 * Counts a tenant's ring: its agents, those that heartbeat within `SILENCE_THRESHOLD_MS` of
 * `now`, and their detections over `DETECTION_WINDOW_MS`, analyst-marked false positives apart.
 */
export async function loadRingActivity(db: PrismaClient, tenantId: string, ring: Ring, now: Date): Promise<RingActivity> {
  const totalAgents = await db.agent.count({ where: { tenantId, ring } });
  const healthyAgents = await db.agent.count({
    where: { tenantId, ring, lastSeen: { gte: new Date(now.getTime() - SILENCE_THRESHOLD_MS) } },
  });

  const agents = await db.agent.findMany({ where: { tenantId, ring }, select: { id: true } });
  const recentDetectionsOfRing = {
    tenantId,
    agentId: { in: agents.map((agent) => agent.id) },
    timestamp: { gte: new Date(now.getTime() - DETECTION_WINDOW_MS) },
  };
  const recentDetections = await db.detection.count({ where: recentDetectionsOfRing });
  const falsePositives = await db.detection.count({ where: { ...recentDetectionsOfRing, ...analystMarkedFalsePositive } });
  return { totalAgents, healthyAgents, recentDetections, falsePositives };
}

/**
 * The ring's latest release, halted and rolled-back ones included, so a halt is not hidden
 * behind the previous active row.
 */
export function latestContentRelease(db: PrismaClient, tenantId: string, ring: Ring) {
  return db.contentRelease.findFirst({
    where: { tenantId, ring },
    orderBy: { releaseVersion: "desc" },
    select: { releaseVersion: true, status: true, releasedAt: true },
  });
}
