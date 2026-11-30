import type { Case, PrismaClient } from "@prisma/client";
import { loadFleet, type FleetAgent } from "@/lib/fleet/fleet";
import { loadRings, type RingStatus } from "@/lib/content/rings";
import { countByStatus } from "@/lib/fleet/view";
import type { FleetStatus } from "@/lib/fleet/health";
import { SEVERITY_ORDER } from "@/lib/ui/tone";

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

/** The most unsettled cases read to pick the overview's list from; enough to sort by severity. */
const TRIAGE_CANDIDATES = 200;

export type Overview = {
  unsettledCases: number;
  unsettledBySeverity: Record<string, number>;
  triage: Case[];
  recentDetections: number;
  hosts: number;
  hostsByStatus: Record<FleetStatus, number>;
  attention: FleetAgent[];
  rings: RingStatus[];
};

export async function loadOverview(prisma: PrismaClient, tenantId: string, now: Date): Promise<Overview> {
  const unsettled = { tenantId, status: { in: [...UNSETTLED_CASE_STATUSES] } };
  const [bySeverity, candidates, recentDetections, agents, { rings }] = await Promise.all([
    prisma.case.groupBy({ by: ["severity"], where: unsettled, _count: { _all: true } }),
    prisma.case.findMany({ where: unsettled, orderBy: { createdAt: "desc" }, take: TRIAGE_CANDIDATES }),
    prisma.detection.count({ where: { tenantId, timestamp: { gte: new Date(now.getTime() - RECENT_DETECTIONS_MS) } } }),
    loadFleet(prisma, tenantId, now),
    loadRings(prisma, tenantId),
  ]);
  const unsettledBySeverity = Object.fromEntries(bySeverity.map((row) => [row.severity, row._count._all]));
  return {
    unsettledCases: bySeverity.reduce((sum, row) => sum + row._count._all, 0),
    unsettledBySeverity,
    triage: triageOrder(candidates).slice(0, OVERVIEW_LIST_SIZE),
    recentDetections,
    hosts: agents.length,
    hostsByStatus: countByStatus(agents),
    attention: needingAttention(agents).slice(0, OVERVIEW_LIST_SIZE),
    rings,
  };
}

function severityRank(severity: string): number {
  const rank = (SEVERITY_ORDER as readonly string[]).indexOf(severity);
  return rank === -1 ? SEVERITY_ORDER.length : rank;
}

/** Cases in the order to look at them: most severe first, then the newest. */
export function triageOrder<C extends Pick<Case, "severity" | "createdAt">>(cases: C[]): C[] {
  return [...cases].sort(
    (a, b) => severityRank(a.severity) - severityRank(b.severity) || b.createdAt.getTime() - a.createdAt.getTime()
  );
}

/** The hosts a person should look at: silent and degraded ones, in the fleet's own worst-first order. */
export function needingAttention<A extends Pick<FleetAgent, "status">>(agents: A[]): A[] {
  return agents.filter((agent) => agent.status === "silent" || agent.status === "degraded");
}
