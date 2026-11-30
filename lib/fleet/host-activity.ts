import { and, count, countDistinct, desc, eq, gte, inArray } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import type { Executor } from "@/lib/db";
import { cases, detections } from "@/lib/db/schema";
import { UNSETTLED_CASE_STATUSES } from "@/lib/cases/unsettled";
import { detectionTitle } from "@/lib/detections/view";

/**
 * What a host did and what it is part of: its detections and the cases they were grouped into.
 * A case has no host column; it is one host's grouping of detections, so a host's cases are the
 * cases of its detections. Scoped to the tenant like every console read. Server only.
 */

type Case = typeof cases.$inferSelect;

/** Builds the subqueries a statement embeds; they run as part of that statement, on its client. */
const subquery = new QueryBuilder();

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
export async function loadHostActivity(db: Executor, tenantId: string, agentId: string, now: Date): Promise<HostActivity> {
  const since = new Date(now.getTime() - RECENT_ACTIVITY_MS);
  const ofHost = and(eq(detections.tenantId, tenantId), eq(detections.agentId, agentId));
  const [rows, recentDetections, openCases] = await Promise.all([
    db
      .select({
        id: detections.id,
        timestamp: detections.timestamp,
        technique: detections.technique,
        severity: detections.severity,
        caseId: detections.caseId,
        meta: detections.meta,
      })
      .from(detections)
      .where(ofHost)
      .orderBy(desc(detections.timestamp))
      .limit(HOST_DETECTIONS_LISTED),
    db.$count(detections, and(ofHost, gte(detections.timestamp, since))),
    db
      .select()
      .from(cases)
      .where(
        and(
          eq(cases.tenantId, tenantId),
          inArray(cases.id, subquery.select({ caseId: detections.caseId }).from(detections).where(ofHost)),
          inArray(cases.status, [...UNSETTLED_CASE_STATUSES])
        )
      )
      .orderBy(desc(cases.createdAt)),
  ]);
  const detectionsListed = rows.map(({ meta, ...row }) => ({ ...row, title: detectionTitle(meta) }));
  return { openCases, detections: detectionsListed, recentDetections };
}

export type HostCounts = { openCases: number; recentDetections: number };

/** For the hosts directory: each host's open cases and last-day detections, in two grouped reads. */
export async function loadHostCounts(db: Executor, tenantId: string, now: Date): Promise<Map<string, HostCounts>> {
  const since = new Date(now.getTime() - RECENT_ACTIVITY_MS);
  const [recent, inOpenCases] = await Promise.all([
    db
      .select({ agentId: detections.agentId, detections: count() })
      .from(detections)
      .where(and(eq(detections.tenantId, tenantId), gte(detections.timestamp, since)))
      .groupBy(detections.agentId),
    db
      .select({ agentId: detections.agentId, openCases: countDistinct(detections.caseId) })
      .from(detections)
      .innerJoin(cases, eq(cases.id, detections.caseId))
      .where(and(eq(detections.tenantId, tenantId), inArray(cases.status, [...UNSETTLED_CASE_STATUSES])))
      .groupBy(detections.agentId),
  ]);
  const counts = new Map<string, HostCounts>();
  const entry = (agentId: string): HostCounts => {
    const existing = counts.get(agentId);
    if (existing) return existing;
    const created = { openCases: 0, recentDetections: 0 };
    counts.set(agentId, created);
    return created;
  };
  for (const row of recent) entry(row.agentId).recentDetections = row.detections;
  for (const row of inOpenCases) entry(row.agentId).openCases = row.openCases;
  return counts;
}
