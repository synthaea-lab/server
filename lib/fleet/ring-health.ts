import { and, eq, gte, inArray } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import type { Executor } from "@/lib/db";
import { agents, contentReleases, detections } from "@/lib/db/schema";
import { analystMarkedFalsePositive } from "@/lib/cases/detection-verdict";
import { MAX_SILENT_RATE } from "@/lib/content/ring-regression";
import { newestRelease, type Release } from "@/lib/content/release-store";
import type { Ring } from "@/lib/content/rings";
import { SILENCE_THRESHOLD_MS } from "@/lib/fleet/health";
import { heardSince } from "@/lib/fleet/silence";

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

/** Builds the subqueries a statement embeds; they run as part of that statement, on its client. */
const subquery = new QueryBuilder();

/**
 * Counts a tenant's ring: its agents, those that heartbeat within `SILENCE_THRESHOLD_MS` of
 * `now`, and their detections over `DETECTION_WINDOW_MS`, analyst-marked false positives apart.
 */
export async function loadRingActivity(db: Executor, tenantId: string, ring: Ring, now: Date): Promise<RingActivity> {
  const inRing = and(eq(agents.tenantId, tenantId), eq(agents.ring, ring));
  const totalAgents = await db.$count(agents, inRing);
  const healthyAgents = await db.$count(agents, and(inRing, heardSince(new Date(now.getTime() - SILENCE_THRESHOLD_MS))));

  const recentDetectionsOfRing = and(
    eq(detections.tenantId, tenantId),
    inArray(detections.agentId, subquery.select({ id: agents.id }).from(agents).where(inRing)),
    gte(detections.timestamp, new Date(now.getTime() - DETECTION_WINDOW_MS))
  );
  const recentDetections = await db.$count(detections, recentDetectionsOfRing);
  const falsePositives = await db.$count(detections, and(recentDetectionsOfRing, analystMarkedFalsePositive));
  return { totalAgents, healthyAgents, recentDetections, falsePositives };
}

/**
 * The ring's latest release, halted and rolled-back ones included, so a halt is not hidden
 * behind the previous active row; null when the ring has none.
 */
export async function latestContentRelease(
  db: Executor,
  tenantId: string,
  ring: Ring
): Promise<Pick<Release, "releaseVersion" | "status" | "releasedAt"> | null> {
  const latest = await newestRelease(db, contentReleases, { tenantId, ring });
  return latest ? { releaseVersion: latest.releaseVersion, status: latest.status, releasedAt: latest.releasedAt } : null;
}
