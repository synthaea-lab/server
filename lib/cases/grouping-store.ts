import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db";
import { agents, cases, detections } from "@/lib/db/schema";
import {
  GROUPING_BATCH_SIZE,
  groupingTechnique,
  planGrouping,
  type GroupingPlan,
  type ActiveCase,
  type UngroupedDetection,
} from "@/lib/cases/grouping";
import { ACTIVE_CASE_STATUSES } from "@/lib/hunt/search";

/**
 * The database side of the detection-grouping cron (issue #50): read one tenant's ungrouped
 * detections and active cases, let `planGrouping` decide, then write the plan. Every function runs
 * inside the transaction and advisory lock `runPerTenant` holds for the tenant.
 */

/** One tenant's grouping pass. */
export interface TenantGroupingResult {
  casesCreated: number;
  detectionsGrouped: number;
  moreWorkLikely: boolean;
}

/** The oldest detections still at `caseId: null`, at most one batch. */
export function loadUngrouped(tx: Tx, tenantId: string): Promise<UngroupedDetection[]> {
  return tx
    .select({
      id: detections.id,
      agentId: detections.agentId,
      timestamp: detections.timestamp,
      technique: detections.technique,
      severity: detections.severity,
      meta: detections.meta,
    })
    .from(detections)
    .where(and(eq(detections.tenantId, tenantId), isNull(detections.caseId)))
    .orderBy(asc(detections.timestamp))
    .limit(GROUPING_BATCH_SIZE);
}

/**
 * The tenant's active cases (`ACTIVE_CASE_STATUSES`: `open` or `investigating`), each detection tagged
 * with its grouping technique. An `investigating` case still takes related detections: otherwise a new
 * case would open beside the one an analyst is working (issue #85). A case with no detection is
 * listed with none.
 */
export async function loadActiveCases(tx: Tx, tenantId: string): Promise<ActiveCase[]> {
  const rows = await tx
    .select({
      caseId: cases.id,
      severity: cases.severity,
      agentId: detections.agentId,
      timestamp: detections.timestamp,
      technique: detections.technique,
      // Only `meta.techniques` is read for the evidence already in active cases: the rest of
      // `meta` (attributions, further triggering events) is not needed to group.
      listedTechniques: sql<unknown>`${detections.meta}->'techniques'`,
    })
    .from(cases)
    .leftJoin(detections, eq(detections.caseId, cases.id))
    .where(and(eq(cases.tenantId, tenantId), inArray(cases.status, [...ACTIVE_CASE_STATUSES])));
  const byId = new Map<string, ActiveCase>();
  for (const row of rows) {
    const active = byId.get(row.caseId) ?? { id: row.caseId, severity: row.severity, detections: [] };
    byId.set(row.caseId, active);
    if (row.agentId !== null && row.timestamp !== null && row.technique !== null) {
      active.detections.push({
        agentId: row.agentId,
        timestamp: row.timestamp,
        technique: groupingTechnique(row.technique, row.listedTechniques),
      });
    }
  }
  return Array.from(byId.values());
}

/** Hostname of each of the tenant's agents, for new case titles. */
export async function loadHostnames(tx: Tx, tenantId: string): Promise<Map<string, string | null>> {
  const rows = await tx.select({ id: agents.id, hostname: agents.hostname }).from(agents).where(eq(agents.tenantId, tenantId));
  return new Map(rows.map((a) => [a.id, a.hostname]));
}

/**
 * Writes a plan: creates the new cases in plan order, raises the severity of existing cases (one
 * update per case), then moves the detections (one update per target case).
 */
export async function applyGroupingPlan(tx: Tx, tenantId: string, plan: GroupingPlan): Promise<void> {
  const assignments = new Map(plan.assignments);
  for (const { title, severity, detectionIds } of plan.newCases) {
    const [created] = await tx.insert(cases).values({ tenantId, title, severity, status: "open" }).returning({ id: cases.id });
    assignments.set(created.id, detectionIds);
  }

  for (const [caseId, severity] of Array.from(plan.severityBumps)) {
    await tx.update(cases).set({ severity }).where(eq(cases.id, caseId));
  }

  for (const [caseId, detectionIds] of Array.from(assignments)) {
    await tx.update(detections).set({ caseId }).where(inArray(detections.id, detectionIds));
  }
}

/** Groups one tenant's ungrouped detections: load, plan, apply. */
export async function groupOneTenant(tx: Tx, tenantId: string): Promise<TenantGroupingResult> {
  const ungrouped = await loadUngrouped(tx, tenantId);
  if (ungrouped.length === 0) {
    return { casesCreated: 0, detectionsGrouped: 0, moreWorkLikely: false };
  }

  const plan = planGrouping(ungrouped, await loadActiveCases(tx, tenantId), await loadHostnames(tx, tenantId));
  await applyGroupingPlan(tx, tenantId, plan);

  return {
    casesCreated: plan.newCases.length,
    detectionsGrouped: ungrouped.length,
    // A full batch doesn't prove more is queued (could land exactly on the
    // cap), but it's the cheap signal available without a second count query —
    // a false positive here just costs one extra tick that finds nothing left.
    moreWorkLikely: ungrouped.length === GROUPING_BATCH_SIZE,
  };
}
