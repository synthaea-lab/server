import { and, asc, count, desc, eq, gt, gte, ilike, inArray, like, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { Db, Tx } from "@/lib/db";
import { containsPattern } from "@/lib/db/errors";
import { limitTransactionTime } from "@/lib/db/locks";
import { detections } from "@/lib/db/schema";
import { HUNT_SAMPLE_SIZE, HUNT_STATEMENT_TIMEOUT_MS, type HuntQuery } from "@/lib/hunt/hunt";

/**
 * A saved hunt's query over the detection store (#61), compiled to query-builder conditions and
 * run. **Server only**: it reaches the database client, which `lib/hunt/hunt.ts` (imported by
 * client components) must not. Every value of the query is a bound parameter.
 */

/** `column` is one of `techniques`: `T1059` matches `T1059` and every `T1059.xxx`; `T1059.001` only itself. */
export function matchesAnyTechnique(column: PgColumn, techniques: readonly string[]): SQL {
  const clause = or(...techniques.map((t) => (t.includes(".") ? eq(column, t) : or(eq(column, t), like(column, `${t}.%`)))));
  if (!clause) throw new RangeError("a technique filter names at least one technique");
  return clause;
}

/**
 * The conditions of a query, always including the tenant and the window. The text is matched
 * against the event's JSON as text: the `::text` cast is a `sql` fragment, which the query
 * builder has no call for.
 */
export function huntConditions(tenantId: string, query: HuntQuery, now: Date): SQL[] {
  const since = new Date(now.getTime() - query.lastHours * 3_600_000);
  const conditions = [eq(detections.tenantId, tenantId), gte(detections.timestamp, since)];
  if (query.techniques) conditions.push(matchesAnyTechnique(detections.technique, query.techniques));
  if (query.severities) conditions.push(inArray(detections.severity, query.severities));
  if (query.agentIds) conditions.push(inArray(detections.agentId, query.agentIds));
  if (query.text) conditions.push(ilike(sql<string>`${detections.event}::text`, containsPattern(query.text)));
  return conditions;
}

export type HuntResult = { matchCount: number; newMatchCount: number; sample: string[] };

/** Test seams: a shorter statement timeout, and SQL to run first (a `pg_sleep` to force a slow search). */
export type ExecuteOptions = {
  statementTimeoutMs?: number;
  beforeQuery?: (tx: Tx) => Promise<unknown>;
};

/**
 * Runs `query` for `tenantId` as of `now`. `newSince` (the previous run's start, or null
 * on the first run) bounds what counts as a new match: detections ingested after it.
 * Runs inside a transaction with a statement timeout, so a costly text search is
 * cancelled instead of holding the database.
 */
export async function executeHunt(
  db: Db,
  tenantId: string,
  query: HuntQuery,
  now: Date,
  newSince: Date | null,
  options: ExecuteOptions = {}
): Promise<HuntResult> {
  const where = and(...huntConditions(tenantId, query, now));
  return db.transaction(async (tx) => {
    await limitTransactionTime(tx, options.statementTimeoutMs ?? HUNT_STATEMENT_TIMEOUT_MS);
    await options.beforeQuery?.(tx);
    const [counts] = await tx.select({ total: count(), fresh: newMatches(newSince) }).from(detections).where(where);
    const sample = await tx
      .select({ id: detections.id })
      .from(detections)
      .where(where)
      .orderBy(desc(detections.timestamp), asc(detections.id))
      .limit(HUNT_SAMPLE_SIZE);
    return { matchCount: counts.total, newMatchCount: counts.fresh, sample: sample.map((r) => r.id) };
  });
}

/**
 * How many of the matches were ingested after `newSince` (all of them on a first run), counted
 * in the same statement as the total. `count(*) filter (where …)` is a `sql` fragment: the query
 * builder's `count` takes no filter.
 */
function newMatches(newSince: Date | null): SQL<number> {
  if (newSince === null) return count();
  return sql<number>`count(*) filter (where ${gt(detections.createdAt, newSince)})`.mapWith(Number);
}
