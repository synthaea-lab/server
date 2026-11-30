import { and, count, desc, eq, inArray } from "drizzle-orm";
import { describeEntity } from "@/lib/cases/fleet-case-view";
import { CASE_VIEWS, type CaseView } from "@/lib/cases/case-views";
import { countDetectionsHeld } from "@/lib/cases/detection-count";
import { findFleetCasesWithEntities } from "@/lib/cases/fleet-case-load";
import type { Executor } from "@/lib/db";
import { agents, cases, detections, fleetCases } from "@/lib/db/schema";
import { SEVERITY_ORDER } from "@/lib/ui/tone";

/**
 * The case queue: a host's cases and the fleet cases in one list, the order an analyst works it.
 * A fleet case is the same job as a host case (decide, then close it), so it is a row of the same
 * list with what tells it apart: how many hosts it spans and what they share. Server only for the
 * loader; `queueCounts` and `queueHref` are pure.
 */

/** The most rows one view of the queue lists; the page says when there were more. */
export const QUEUE_LIMIT = 200;

export type QueueKind = "case" | "fleet_case";

export type QueueItem = {
  kind: QueueKind;
  id: string;
  title: string;
  severity: string;
  status: string;
  createdAt: Date;
  /** The hosts the case spans: one host's id and name, or a fleet case's count. */
  hosts: { count: number; first: { id: string; hostname: string | null } | null };
  detections: number;
};

export type Queue = { items: QueueItem[]; counts: Record<CaseView["key"], number>; truncated: boolean };

/** A queue row's own page. */
export function queueItemHref(item: Pick<QueueItem, "kind" | "id">): string {
  return item.kind === "case" ? `/console/cases/${item.id}` : `/console/fleet-cases/${item.id}`;
}

/** The queue's address for a view and a selected row; the open view with nothing chosen is the bare page. */
export function queueHref(view: CaseView["key"], selected: Pick<QueueItem, "kind" | "id"> | null): string {
  const query = new URLSearchParams();
  if (view !== "open") query.set("view", view);
  if (selected) query.set(selected.kind === "case" ? "case" : "fleet", selected.id);
  const text = query.toString();
  return text ? `/console/cases?${text}` : "/console/cases";
}

/** How many rows each view holds, from a count per stored status of both kinds. */
export function queueCounts(byStatus: { status: string; count: number }[]): Record<CaseView["key"], number> {
  const counts = { open: 0, closed: 0, all: 0 };
  for (const { status, count } of byStatus) {
    counts.all += count;
    for (const view of CASE_VIEWS) if (view.statuses?.includes(status as never)) counts[view.key] += count;
  }
  return counts;
}

export async function loadQueue(db: Executor, tenantId: string, view: CaseView): Promise<Queue> {
  const [caseItems, fleetItems, caseStatuses, fleetStatuses] = await Promise.all([
    loadCaseItems(db, tenantId, view),
    loadFleetCaseItems(db, tenantId, view),
    countByStatus(db, cases, tenantId),
    countByStatus(db, fleetCases, tenantId),
  ]);
  const items = [...caseItems, ...fleetItems];
  return {
    items: triageOrder(items).slice(0, QUEUE_LIMIT),
    counts: queueCounts([...caseStatuses, ...fleetStatuses]),
    truncated: caseItems.length > QUEUE_LIMIT || fleetItems.length > QUEUE_LIMIT || items.length > QUEUE_LIMIT,
  };
}

/** The view's statuses of `table`'s rows of the tenant; every status for a view that lists all. */
function inView(table: typeof cases | typeof fleetCases, tenantId: string, view: CaseView) {
  return and(eq(table.tenantId, tenantId), view.statuses ? inArray(table.status, [...view.statuses]) : undefined);
}

/** The view's host cases, newest first, one more than the queue lists so it can tell it was cut. */
async function loadCaseItems(db: Executor, tenantId: string, view: CaseView): Promise<QueueItem[]> {
  const rows = await db
    .select()
    .from(cases)
    .where(inView(cases, tenantId, view))
    .orderBy(desc(cases.createdAt))
    .limit(QUEUE_LIMIT + 1);
  const ids = rows.map((c) => c.id);
  const [hostOf, detectionCount] = await Promise.all([caseHosts(db, tenantId, ids), countDetectionsHeld(db, detections.caseId, ids)]);
  return rows.map((c) => ({
    kind: "case" as const,
    id: c.id,
    title: c.title,
    severity: c.severity,
    status: c.status,
    createdAt: c.createdAt,
    hosts: hostOf.get(c.id) ?? { count: 0, first: null },
    detections: detectionCount.get(c.id) ?? 0,
  }));
}

/** The view's fleet cases, newest first, one more than the queue lists so it can tell it was cut. */
async function loadFleetCaseItems(db: Executor, tenantId: string, view: CaseView): Promise<QueueItem[]> {
  const rows = await findFleetCasesWithEntities(db, {
    where: inView(fleetCases, tenantId, view),
    orderBy: [desc(fleetCases.createdAt)],
    limit: QUEUE_LIMIT + 1,
  });
  const detectionCount = await countDetectionsHeld(db, detections.fleetCaseId, rows.map((f) => f.id));
  return rows.map((f) => ({
    kind: "fleet_case" as const,
    id: f.id,
    title: `Shared ${f.entities.map((e) => describeEntity(e).label).join(", ") || "entity"} on ${f.agentCount} hosts`,
    severity: f.severity,
    status: f.status,
    createdAt: f.createdAt,
    hosts: { count: f.agentCount, first: null },
    detections: detectionCount.get(f.id) ?? 0,
  }));
}

/** How many of the tenant's rows of `table` hold each status. */
function countByStatus(db: Executor, table: typeof cases | typeof fleetCases, tenantId: string) {
  return db.select({ status: table.status, count: count() }).from(table).where(eq(table.tenantId, tenantId)).groupBy(table.status);
}

/** The host of each case, from its detections: a case is one host's grouping, so one host. */
async function caseHosts(db: Executor, tenantId: string, caseIds: string[]): Promise<Map<string, QueueItem["hosts"]>> {
  const pairs = await db
    .selectDistinct({ caseId: detections.caseId, agentId: detections.agentId })
    .from(detections)
    .where(and(eq(detections.tenantId, tenantId), inArray(detections.caseId, caseIds)));
  const named = await db
    .select({ id: agents.id, hostname: agents.hostname })
    .from(agents)
    .where(and(eq(agents.tenantId, tenantId), inArray(agents.id, Array.from(new Set(pairs.map((p) => p.agentId))))));
  const hostname = new Map(named.map((a) => [a.id, a.hostname]));
  const hosts = new Map<string, QueueItem["hosts"]>();
  for (const { caseId, agentId } of pairs) {
    if (!caseId) continue;
    const entry = hosts.get(caseId);
    if (entry) entry.count += 1;
    else hosts.set(caseId, { count: 1, first: { id: agentId, hostname: hostname.get(agentId) ?? null } });
  }
  return hosts;
}

function severityRank(severity: string): number {
  const rank = (SEVERITY_ORDER as readonly string[]).indexOf(severity);
  return rank === -1 ? SEVERITY_ORDER.length : rank;
}

/** Cases in the order to look at them: most severe first, then the newest. */
export function triageOrder<C extends { severity: string; createdAt: Date }>(cases: C[]): C[] {
  return [...cases].sort(
    (a, b) => severityRank(a.severity) - severityRank(b.severity) || b.createdAt.getTime() - a.createdAt.getTime()
  );
}
