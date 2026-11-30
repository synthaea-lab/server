import type { PrismaClient } from "@prisma/client";
import { loadQueue, type QueueItem } from "@/lib/cases/queue";
import { CASE_VIEWS } from "@/lib/cases/case-views";
import { loadFleet, type FleetAgent } from "@/lib/fleet/fleet";
import { loadRings, type RingStatus } from "@/lib/content/rings";
import { countByStatus } from "@/lib/fleet/view";
import type { FleetStatus } from "@/lib/fleet/health";

/**
 * The console's overview: what needs a person now. The loader reads; the functions below it
 * decide, over plain data, so the choices are tested without a database.
 */

/** The statuses of a case nobody has closed yet. */
export const UNSETTLED_CASE_STATUSES = ["open", "investigating"] as const;

/** How many cases and hosts each overview list shows; the full lists are one click away. */
export const OVERVIEW_LIST_SIZE = 6;

/** The window of the overview's detection count. */
export const RECENT_DETECTIONS_MS = 24 * 60 * 60 * 1000;

export type Overview = {
  unsettledCases: number;
  unsettledBySeverity: Record<string, number>;
  triage: QueueItem[];
  recentDetections: number;
  hosts: number;
  hostsByStatus: Record<FleetStatus, number>;
  attention: FleetAgent[];
  rings: RingStatus[];
};

export async function loadOverview(prisma: PrismaClient, tenantId: string, now: Date): Promise<Overview> {
  const unsettled = { tenantId, status: { in: [...UNSETTLED_CASE_STATUSES] } };
  const [caseSeverities, fleetSeverities, queue, recentDetections, agents, { rings }] = await Promise.all([
    prisma.case.groupBy({ by: ["severity"], where: unsettled, _count: { _all: true } }),
    prisma.fleetCase.groupBy({ by: ["severity"], where: unsettled, _count: { _all: true } }),
    loadQueue(prisma, tenantId, CASE_VIEWS[0]),
    prisma.detection.count({ where: { tenantId, timestamp: { gte: new Date(now.getTime() - RECENT_DETECTIONS_MS) } } }),
    loadFleet(prisma, tenantId, now),
    loadRings(prisma, tenantId),
  ]);
  const unsettledBySeverity: Record<string, number> = {};
  for (const row of [...caseSeverities, ...fleetSeverities]) unsettledBySeverity[row.severity] = (unsettledBySeverity[row.severity] ?? 0) + row._count._all;
  return {
    unsettledCases: queue.counts.open,
    unsettledBySeverity,
    triage: queue.items.slice(0, OVERVIEW_LIST_SIZE),
    recentDetections,
    hosts: agents.length,
    hostsByStatus: countByStatus(agents),
    attention: needingAttention(agents).slice(0, OVERVIEW_LIST_SIZE),
    rings,
  };
}

/** The hosts a person should look at: silent and degraded ones, in the fleet's own worst-first order. */
export function needingAttention<A extends Pick<FleetAgent, "status">>(agents: A[]): A[] {
  return agents.filter((agent) => agent.status === "silent" || agent.status === "degraded");
}
