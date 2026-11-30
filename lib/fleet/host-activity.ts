import type { Case, PrismaClient } from "@prisma/client";
import { UNSETTLED_CASE_STATUSES } from "@/lib/console/overview";
import { detectionTitle } from "@/lib/detections/view";

/**
 * What a host did and what it is part of: its detections and the cases they were grouped into.
 * A case has no host column; it is one host's grouping of detections, so a host's cases are the
 * cases of its detections. Scoped to the tenant like every console read. Server only.
 */

type ActivityDb = Pick<PrismaClient, "detection" | "case">;

/** The window of "recent" on the hosts directory and a host's page. */
export const RECENT_ACTIVITY_MS = 24 * 60 * 60 * 1000;

/** How many detections a host's page lists, newest first. */
export const HOST_DETECTIONS_LISTED = 50;

export type HostDetection = {
  id: string;
  timestamp: Date;
  technique: string;
  severity: string;
  title: string | null;
  caseId: string | null;
};

export type HostActivity = { openCases: Case[]; detections: HostDetection[]; recentDetections: number };

/** One host's open cases, newest detections, and how many detections it raised in the last day. */
export async function loadHostActivity(db: ActivityDb, tenantId: string, agentId: string, now: Date): Promise<HostActivity> {
  const since = new Date(now.getTime() - RECENT_ACTIVITY_MS);
  const [rows, recentDetections, caseIds] = await Promise.all([
    db.detection.findMany({
      where: { tenantId, agentId },
      orderBy: { timestamp: "desc" },
      take: HOST_DETECTIONS_LISTED,
      select: { id: true, timestamp: true, technique: true, severity: true, caseId: true, meta: true },
    }),
    db.detection.count({ where: { tenantId, agentId, timestamp: { gte: since } } }),
    db.detection.findMany({
      where: { tenantId, agentId, caseId: { not: null } },
      distinct: ["caseId"],
      select: { caseId: true },
    }),
  ]);
  const openCases = await db.case.findMany({
    where: {
      tenantId,
      id: { in: caseIds.flatMap((row) => (row.caseId ? [row.caseId] : [])) },
      status: { in: [...UNSETTLED_CASE_STATUSES] },
    },
    orderBy: { createdAt: "desc" },
  });
  const detections = rows.map(({ meta, ...row }) => ({ ...row, title: detectionTitle(meta) }));
  return { openCases, detections, recentDetections };
}

export type HostCounts = { openCases: number; recentDetections: number };

/** For the hosts directory: each host's open cases and last-day detections, in two grouped reads. */
export async function loadHostCounts(db: ActivityDb, tenantId: string, now: Date): Promise<Map<string, HostCounts>> {
  const since = new Date(now.getTime() - RECENT_ACTIVITY_MS);
  const [recent, inOpenCases] = await Promise.all([
    db.detection.groupBy({ by: ["agentId"], where: { tenantId, timestamp: { gte: since } }, _count: { _all: true } }),
    db.detection.groupBy({
      by: ["agentId", "caseId"],
      where: { tenantId, case: { status: { in: [...UNSETTLED_CASE_STATUSES] } } },
    }),
  ]);
  const counts = new Map<string, HostCounts>();
  const entry = (agentId: string): HostCounts => {
    const existing = counts.get(agentId);
    if (existing) return existing;
    const created = { openCases: 0, recentDetections: 0 };
    counts.set(agentId, created);
    return created;
  };
  for (const row of recent) entry(row.agentId).recentDetections = row._count._all;
  for (const row of inOpenCases) entry(row.agentId).openCases += 1;
  return counts;
}
