import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import type { Executor } from "@/lib/db";
import { huntRuns, hunts } from "@/lib/db/schema";
import type { RunLike } from "@/lib/hunt/view";

/** A row of `hunt_runs`. */
export type HuntRun = typeof huntRuns.$inferSelect;

/**
 * The columns of a run the history lists: every one except `sampleEvents`. A run's event sample is up
 * to 50 rows of typed columns (about 100 KB), so a history of 100 runs would carry about 10 MB; the
 * page shows one sample and reads it on its own.
 */
const HUNT_RUN_HISTORY_COLUMNS = {
  id: huntRuns.id,
  huntId: huntRuns.huntId,
  tenantId: huntRuns.tenantId,
  startedAt: huntRuns.startedAt,
  finishedAt: huntRuns.finishedAt,
  queryVersion: huntRuns.queryVersion,
  query: huntRuns.query,
  matchCount: huntRuns.matchCount,
  newMatchCount: huntRuns.newMatchCount,
  sampleDetectionIds: huntRuns.sampleDetectionIds,
  error: huntRuns.error,
  trigger: huntRuns.trigger,
  truncated: huntRuns.truncated,
  incomplete: huntRuns.incomplete,
};

/** A run as the history lists it: without its event sample. */
export type HistoryRun = Omit<HuntRun, "sampleEvents">;

/** The hunt's newest `limit` runs, newest first, without their event samples. */
export function findRunHistory(db: Executor, tenantId: string, huntId: string, limit: number): Promise<HistoryRun[]> {
  return db
    .select(HUNT_RUN_HISTORY_COLUMNS)
    .from(huntRuns)
    .where(and(eq(huntRuns.huntId, huntId), eq(huntRuns.tenantId, tenantId)))
    .orderBy(desc(huntRuns.startedAt))
    .limit(limit);
}

/** The events a run sampled, as stored; none when the run is not the tenant's. */
export async function findRunSampleEvents(db: Executor, tenantId: string, runId: string): Promise<unknown> {
  const [run] = await db
    .select({ sampleEvents: huntRuns.sampleEvents })
    .from(huntRuns)
    .where(and(eq(huntRuns.id, runId), eq(huntRuns.tenantId, tenantId)))
    .limit(1);
  return run?.sampleEvents;
}

/**
 * The hunt's newest run that produced a result: finished, without an error. A run still going, or
 * one that never finished, has nothing to compare with and is never taken for it.
 */
export async function findLatestResultRun(db: Executor, hunt: { id: string; tenantId: string }): Promise<HuntRun | undefined> {
  const [run] = await db
    .select()
    .from(huntRuns)
    .where(and(eq(huntRuns.huntId, hunt.id), eq(huntRuns.tenantId, hunt.tenantId), isNotNull(huntRuns.finishedAt), isNull(huntRuns.error)))
    .orderBy(desc(huntRuns.startedAt))
    .limit(1);
  return run;
}

/**
 * What the hunt list shows of each hunt's runs (#61): the newest run, which says what is
 * happening, and the newest one that produced a result, which has the numbers. One query with
 * two lateral index lookups per hunt (`hunt_runs (hunt_id, started_at)`), so the page never
 * loads every kept run of every hunt (up to 100 each) to keep two of them.
 */
export type HuntRunSummary = {
  latest: RunLike | null;
  /** The newest finished run without an error: the numbers to show, when `latest` has none. */
  result: { startedAt: Date; matchCount: number; newMatchCount: number } | null;
};

/** Builds the lateral subqueries `newestRunsByHunt` joins; they run as part of its statement. */
const subquery = new QueryBuilder();

/** The hunt's runs, newest first; `resultsOnly` keeps the finished ones without an error. */
function newestRunOf(name: string, resultsOnly: boolean) {
  return subquery
    .select({
      huntId: huntRuns.huntId,
      startedAt: huntRuns.startedAt,
      finishedAt: huntRuns.finishedAt,
      error: huntRuns.error,
      matchCount: huntRuns.matchCount,
      newMatchCount: huntRuns.newMatchCount,
    })
    .from(huntRuns)
    .where(
      and(
        eq(huntRuns.huntId, hunts.id),
        eq(huntRuns.tenantId, hunts.tenantId),
        resultsOnly ? isNotNull(huntRuns.finishedAt) : undefined,
        resultsOnly ? isNull(huntRuns.error) : undefined
      )
    )
    .orderBy(desc(huntRuns.startedAt))
    .limit(1)
    .as(name);
}

export async function newestRunsByHunt(db: Executor, tenantId: string, huntIds: string[]): Promise<Map<string, HuntRunSummary>> {
  const summaries = new Map<string, HuntRunSummary>();
  if (huntIds.length === 0) return summaries;
  const latest = newestRunOf("latest", false);
  const result = newestRunOf("result", true);
  const rows = await db
    .select({
      huntId: hunts.id,
      latest: { startedAt: latest.startedAt, finishedAt: latest.finishedAt, error: latest.error },
      result: { startedAt: result.startedAt, matchCount: result.matchCount, newMatchCount: result.newMatchCount },
    })
    .from(hunts)
    .leftJoinLateral(latest, eq(latest.huntId, hunts.id))
    .leftJoinLateral(result, eq(result.huntId, hunts.id))
    .where(and(eq(hunts.tenantId, tenantId), inArray(hunts.id, huntIds)));
  // A hunt with no run (or no result) has the joined side's columns all null: Drizzle gives it as null.
  for (const row of rows) summaries.set(row.huntId, { latest: row.latest, result: row.result });
  return summaries;
}
