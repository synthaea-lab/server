import type { PrismaClient } from "@prisma/client";
import { describeEntity } from "@/lib/cases/fleet-case-view";
import { CASE_VIEWS, type CaseView } from "@/lib/cases/case-views";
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

type QueueDb = Pick<PrismaClient, "case" | "fleetCase" | "detection" | "agent">;

export async function loadQueue(db: QueueDb, tenantId: string, view: CaseView): Promise<Queue> {
  const where = { tenantId, ...(view.statuses && { status: { in: [...view.statuses] } }) };
  const [cases, fleetCases, caseStatuses, fleetStatuses] = await Promise.all([
    db.case.findMany({ where, orderBy: { createdAt: "desc" }, take: QUEUE_LIMIT + 1, include: { _count: { select: { detections: true } } } }),
    db.fleetCase.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: QUEUE_LIMIT + 1,
      include: { entities: { select: { kind: true, key: true }, orderBy: [{ kind: "asc" }, { key: "asc" }] }, _count: { select: { detections: true } } },
    }),
    db.case.groupBy({ by: ["status"], where: { tenantId }, _count: { _all: true } }),
    db.fleetCase.groupBy({ by: ["status"], where: { tenantId }, _count: { _all: true } }),
  ]);
  const hostOf = await caseHosts(db, tenantId, cases.map((c) => c.id));
  const items: QueueItem[] = [
    ...cases.map((c) => ({
      kind: "case" as const,
      id: c.id,
      title: c.title,
      severity: c.severity,
      status: c.status,
      createdAt: c.createdAt,
      hosts: hostOf.get(c.id) ?? { count: 0, first: null },
      detections: c._count.detections,
    })),
    ...fleetCases.map((f) => ({
      kind: "fleet_case" as const,
      id: f.id,
      title: `Shared ${f.entities.map((e) => describeEntity(e).label).join(", ") || "entity"} on ${f.agentCount} hosts`,
      severity: f.severity,
      status: f.status,
      createdAt: f.createdAt,
      hosts: { count: f.agentCount, first: null },
      detections: f._count.detections,
    })),
  ];
  const counts = queueCounts([...caseStatuses, ...fleetStatuses].map((row) => ({ status: row.status, count: row._count._all })));
  return {
    items: triageOrder(items).slice(0, QUEUE_LIMIT),
    counts,
    truncated: cases.length > QUEUE_LIMIT || fleetCases.length > QUEUE_LIMIT || items.length > QUEUE_LIMIT,
  };
}

/** The host of each case, from its detections: a case is one host's grouping, so one host. */
async function caseHosts(db: Pick<PrismaClient, "detection" | "agent">, tenantId: string, caseIds: string[]): Promise<Map<string, QueueItem["hosts"]>> {
  const pairs = await db.detection.groupBy({ by: ["caseId", "agentId"], where: { tenantId, caseId: { in: caseIds } } });
  const agents = await db.agent.findMany({
    where: { tenantId, id: { in: Array.from(new Set(pairs.map((p) => p.agentId))) } },
    select: { id: true, hostname: true },
  });
  const hostname = new Map(agents.map((a) => [a.id, a.hostname]));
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
