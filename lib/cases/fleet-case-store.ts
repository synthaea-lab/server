import { and, asc, desc, eq, gte, inArray, isNull, ne, or } from "drizzle-orm";
import { candidateHashes, type FleetGroup, type JoinKey, joinDetections } from "@/lib/cases/fleet-case";
import type { Tx } from "@/lib/db";
import { detections, fleetCaseEntities, fleetCases } from "@/lib/db/schema";
import { loadFleetPrevalence } from "@/lib/prevalence/fleet";
import { ranksAtLeast } from "@/lib/cases/severity";

/**
 * The database side of the fleet-case join cron (issue #62, box 1): read one tenant's recent
 * detections, let `joinDetections` (`lib/cases/fleet-case.ts`) group them by shared entity, then write
 * the groups as fleet cases, as `lib/cases/grouping-store.ts` does for #50. Every function runs
 * inside the transaction and advisory lock `runPerTenant` holds for the tenant.
 */

/** How far back detections are read: the join window is a day, so a week leaves room for a late
 * detection to join an older sighting without the sweep reading the whole table. */
const JOIN_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

/** Per-tenant cap on detections read in one invocation, newest first (the same reasoning as
 * `GROUPING_BATCH_SIZE`: a bounded transaction, and the next tick continues). */
const JOIN_BATCH_SIZE = 5000;

/** One tenant's join pass. */
export interface TenantJoinResult {
  fleetCasesCreated: number;
  fleetCasesMerged: number;
  detectionsJoined: number;
  moreWorkLikely: boolean;
}

/**
 * One tenant's join pass: read its last week of detections (at most `JOIN_BATCH_SIZE`, newest first),
 * group them, and upsert each group as a fleet case.
 */
export async function joinOneTenant(tx: Tx, tenantId: string): Promise<TenantJoinResult> {
  const recent = await loadRecentDetections(tx, tenantId);
  const moreWorkLikely = recent.length === JOIN_BATCH_SIZE;
  const prevalence = await loadFleetPrevalence(tx, tenantId, candidateHashes(recent));
  const groups = joinDetections(recent, prevalence);

  let fleetCasesCreated = 0;
  let fleetCasesMerged = 0;
  let detectionsJoined = 0;
  for (const group of groups) {
    const outcome = await upsertGroup(tx, tenantId, group);
    fleetCasesCreated += outcome.created ? 1 : 0;
    fleetCasesMerged += outcome.merged;
    detectionsJoined += outcome.detectionsJoined;
  }
  return { fleetCasesCreated, fleetCasesMerged, detectionsJoined, moreWorkLikely };
}

/** The tenant's detections of the lookback window, newest first, at most one batch. */
function loadRecentDetections(tx: Tx, tenantId: string) {
  return tx
    .select({
      id: detections.id,
      agentId: detections.agentId,
      timestamp: detections.timestamp,
      severity: detections.severity,
      event: detections.event,
      fleetCaseId: detections.fleetCaseId,
    })
    .from(detections)
    .where(and(eq(detections.tenantId, tenantId), gte(detections.timestamp, new Date(Date.now() - JOIN_LOOKBACK_MS))))
    .orderBy(desc(detections.timestamp))
    .limit(JOIN_BATCH_SIZE);
}

/**
 * Writes one group: creates a fleet case, or grows the oldest case that already holds one of the
 * group's entities and merges the others into it, then links the detections and recomputes the
 * case's counts, window and severity (never lowered).
 */
async function upsertGroup(tx: Tx, tenantId: string, group: FleetGroup) {
  const { targetId, created, merged } = await targetCaseFor(tx, tenantId, group);
  const detectionsJoined = await linkGroupToCase(tx, tenantId, group, targetId);
  await refreshCaseSummary(tx, tenantId, targetId);
  return { created, merged, detectionsJoined };
}

/** The case the group goes to: a new one when none of its entities is known yet, else the oldest
 * case holding one of them, with every other such case merged into it. */
async function targetCaseFor(
  tx: Tx,
  tenantId: string,
  group: FleetGroup
): Promise<{ targetId: string; created: boolean; merged: number }> {
  const existingIds = await casesHoldingEntities(tx, tenantId, group.entities);
  if (existingIds.length === 0) return { targetId: await createCaseFor(tx, tenantId, group), created: true, merged: 0 };
  const [oldest, ...others] = await tx
    .select({ id: fleetCases.id })
    .from(fleetCases)
    .where(inArray(fleetCases.id, existingIds))
    .orderBy(asc(fleetCases.createdAt), asc(fleetCases.id));
  if (others.length > 0) await mergeCasesInto(tx, oldest.id, others.map((o) => o.id));
  return { targetId: oldest.id, created: false, merged: others.length };
}

/** The ids of the fleet cases that already hold one of `entities`. */
async function casesHoldingEntities(tx: Tx, tenantId: string, entities: JoinKey[]): Promise<string[]> {
  if (entities.length === 0) return [];
  const known = await tx
    .select({ fleetCaseId: fleetCaseEntities.fleetCaseId })
    .from(fleetCaseEntities)
    .where(
      and(
        eq(fleetCaseEntities.tenantId, tenantId),
        or(...entities.map((e) => and(eq(fleetCaseEntities.kind, e.kind), eq(fleetCaseEntities.key, e.key))))
      )
    );
  return Array.from(new Set(known.map((k) => k.fleetCaseId)));
}

/** Opens the fleet case of a group none of whose entities is known yet; returns its id. */
async function createCaseFor(tx: Tx, tenantId: string, group: FleetGroup): Promise<string> {
  const [row] = await tx
    .insert(fleetCases)
    .values({
      tenantId,
      severity: group.severity,
      agentCount: group.agentIds.length,
      firstAt: group.firstAt,
      lastAt: group.lastAt,
    })
    .returning({ id: fleetCases.id });
  return row.id;
}

async function mergeCasesInto(tx: Tx, targetId: string, otherIds: string[]): Promise<void> {
  await tx.update(detections).set({ fleetCaseId: targetId }).where(inArray(detections.fleetCaseId, otherIds));
  await tx.update(fleetCaseEntities).set({ fleetCaseId: targetId }).where(inArray(fleetCaseEntities.fleetCaseId, otherIds));
  await tx.delete(fleetCases).where(inArray(fleetCases.id, otherIds));
}

/** Records the group's entities and detections on the case; returns how many detections moved to it. */
async function linkGroupToCase(tx: Tx, tenantId: string, group: FleetGroup, targetId: string): Promise<number> {
  await tx
    .insert(fleetCaseEntities)
    .values(group.entities.map((e) => ({ tenantId, fleetCaseId: targetId, kind: e.kind, key: e.key })))
    .onConflictDoNothing();
  // Only the detections not already on this case, so a rerun does not bump `updatedAt` (the
  // staleness of a case narrative compares against it).
  const linked = await tx
    .update(detections)
    .set({ fleetCaseId: targetId })
    .where(
      and(
        eq(detections.tenantId, tenantId),
        inArray(detections.id, group.detectionIds),
        or(isNull(detections.fleetCaseId), ne(detections.fleetCaseId, targetId))
      )
    )
    .returning({ id: detections.id });
  return linked.length;
}

/** Recomputed from every detection of the case, not only this batch: it may be wider. Written only
 * when it changed, for the same `updatedAt` reason as above. */
async function refreshCaseSummary(tx: Tx, tenantId: string, targetId: string): Promise<void> {
  const members = await tx
    .select({ agentId: detections.agentId, timestamp: detections.timestamp, severity: detections.severity })
    .from(detections)
    .where(and(eq(detections.tenantId, tenantId), eq(detections.fleetCaseId, targetId)));
  const [current] = await tx.select().from(fleetCases).where(eq(fleetCases.id, targetId));
  if (current === undefined) throw new Error(`fleet case ${targetId} is gone before its summary was refreshed`);
  const times = members.map((m) => m.timestamp.getTime());
  const next = {
    agentCount: new Set(members.map((m) => m.agentId)).size,
    firstAt: new Date(Math.min(...times)),
    lastAt: new Date(Math.max(...times)),
    severity: members.reduce(
      (top, m) => (ranksAtLeast(m.severity, top) ? m.severity : top),
      current.severity
    ),
  };
  if (
    next.agentCount !== current.agentCount ||
    next.firstAt.getTime() !== current.firstAt.getTime() ||
    next.lastAt.getTime() !== current.lastAt.getTime() ||
    next.severity !== current.severity
  ) {
    await tx.update(fleetCases).set(next).where(eq(fleetCases.id, targetId));
  }
}
