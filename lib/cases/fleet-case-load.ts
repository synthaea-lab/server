import { and, asc, desc, eq, inArray, type SQL } from "drizzle-orm";
import { countDetectionsHeld } from "@/lib/cases/detection-count";
import type { Executor } from "@/lib/db";
import { agents, detections, fleetCaseEntities, fleetCases } from "@/lib/db/schema";

/**
 * Reading fleet cases for the console and the API (#62). Every query is scoped to the tenant, so
 * another tenant's fleet case is "not found", never its contents. Server only.
 */

/** The most fleet cases one list answers; the page says when there were more. */
export const FLEET_CASE_LIST_LIMIT = 200;
/** The most detections one fleet case shows; the page says when there were more. */
export const FLEET_CASE_DETECTIONS_LIMIT = 200;

export type FleetCaseSummary = {
  id: string;
  severity: string;
  status: string;
  agentCount: number;
  detectionCount: number;
  firstAt: Date;
  lastAt: Date;
  entities: FleetCaseEntity[];
};

export type FleetCaseEntity = { kind: string; key: string };

/** Which fleet cases a reader lists, in what order, and how many at most. */
export type FleetCaseQuery = { where: SQL | undefined; orderBy: SQL[]; limit: number };

/** Fleet cases with their entities, by kind then key. */
export async function findFleetCasesWithEntities(db: Executor, { where, orderBy, limit }: FleetCaseQuery) {
  const rows = await db.query.fleetCases.findMany({
    where,
    orderBy,
    limit,
    with: {
      fleetCaseEntities: {
        columns: { kind: true, key: true },
        orderBy: [asc(fleetCaseEntities.kind), asc(fleetCaseEntities.key)],
      },
    },
  });
  return rows.map(({ fleetCaseEntities: entities, ...row }) => ({ ...row, entities }));
}

export async function listFleetCases(db: Executor, tenantId: string): Promise<{ cases: FleetCaseSummary[]; truncated: boolean }> {
  const rows = await findFleetCasesWithEntities(db, {
    where: eq(fleetCases.tenantId, tenantId),
    orderBy: [desc(fleetCases.lastAt), asc(fleetCases.id)],
    limit: FLEET_CASE_LIST_LIMIT + 1,
  });
  const listed = rows.slice(0, FLEET_CASE_LIST_LIMIT);
  const detectionCount = await countDetectionsHeld(db, detections.fleetCaseId, listed.map((r) => r.id));
  const cases = listed.map((r) => ({
    id: r.id,
    severity: r.severity,
    status: r.status,
    agentCount: r.agentCount,
    detectionCount: detectionCount.get(r.id) ?? 0,
    firstAt: r.firstAt,
    lastAt: r.lastAt,
    entities: r.entities,
  }));
  return { cases, truncated: rows.length > FLEET_CASE_LIST_LIMIT };
}

export type FleetCaseDetail = Omit<FleetCaseSummary, "detectionCount"> & {
  agents: { id: string; hostname: string | null }[];
  detections: {
    id: string;
    agentId: string;
    timestamp: Date;
    technique: string;
    severity: string;
    caseId: string | null;
  }[];
  detectionsTruncated: boolean;
};

/** One fleet case of this tenant, or `null`. Detections are listed oldest first. */
export async function loadFleetCase(db: Executor, tenantId: string, id: string): Promise<FleetCaseDetail | null> {
  const [row] = await findFleetCasesWithEntities(db, {
    where: and(eq(fleetCases.id, id), eq(fleetCases.tenantId, tenantId)),
    orderBy: [],
    limit: 1,
  });
  if (!row) return null;

  const found = await db
    .select({
      id: detections.id,
      agentId: detections.agentId,
      timestamp: detections.timestamp,
      technique: detections.technique,
      severity: detections.severity,
      caseId: detections.caseId,
    })
    .from(detections)
    .where(and(eq(detections.fleetCaseId, row.id), eq(detections.tenantId, tenantId)))
    .orderBy(asc(detections.timestamp), asc(detections.id))
    .limit(FLEET_CASE_DETECTIONS_LIMIT + 1);
  const shown = found.slice(0, FLEET_CASE_DETECTIONS_LIMIT);
  return {
    id: row.id,
    severity: row.severity,
    status: row.status,
    agentCount: row.agentCount,
    firstAt: row.firstAt,
    lastAt: row.lastAt,
    entities: row.entities,
    agents: await hostsOf(db, tenantId, shown),
    detections: shown,
    detectionsTruncated: found.length > FLEET_CASE_DETECTIONS_LIMIT,
  };
}

/** The tenant's hosts the detections were seen on, by id. */
function hostsOf(db: Executor, tenantId: string, seen: { agentId: string }[]) {
  const agentIds = Array.from(new Set(seen.map((d) => d.agentId)));
  return db
    .select({ id: agents.id, hostname: agents.hostname })
    .from(agents)
    .where(and(inArray(agents.id, agentIds), eq(agents.tenantId, tenantId)))
    .orderBy(asc(agents.id));
}
