import { and, asc, eq, gt, inArray, isNotNull, max, sql } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import type { Db, Executor, Tx } from "@/lib/db";
import { limitTransactionTime, takeTransactionLock } from "@/lib/db/locks";
import { huntRuns, hunts } from "@/lib/db/schema";
import type { RunTrigger } from "@/lib/domain";
import {
  describeRunError,
  HUNT_RUNS_KEPT,
  HUNT_TRANSACTION_TIMEOUT_MS,
  MAX_RUNS_PER_TENANT_PER_MINUTE,
  RunUnavailableError,
} from "@/lib/hunt/hunt";
import { executeHunt, type ExecuteOptions } from "@/lib/hunt/detection-hunt";
import { findLatestResultRun, type HuntRun } from "@/lib/hunt/runs";
import type { Hunt } from "@/lib/hunt/store";
import { isEventQuery, parseSavedHuntQuery } from "@/lib/hunt/input";
import { runEventHuntWithinLimit, type EventHuntResult } from "@/lib/hunt/events-search";
import { eventArchiveFromEnv } from "@/lib/lake/env";
import type { EventArchive } from "@/lib/lake/store";
import { notifyHuntNewMatches } from "@/lib/notify/hunt-matches";

/**
 * Running saved hunts and keeping their history (#61): the part of the hunt code that talks to the
 * database's run history and to the notification outbox. **Server only.** The query model, its
 * validation and the constants stay in `lib/hunt/hunt.ts`, which client components import; this module
 * reaches `node:crypto` through the outbox, so a client component that imported it would break the
 * browser bundle (#926). `tests/unit/client-bundle-imports.test.ts` fails when one does.
 */

export type { RunTrigger } from "@/lib/domain";

/**
 * `ExecuteOptions` (test seams of a detection hunt) and, for a hunt over the event archive, what can
 * be read: `archive` defaults to the environment's (`eventArchiveFromEnv`), read only when the hunt
 * is an event hunt. `eventTimeoutMs` is the seam for the archive read's deadline.
 */
export type RunOptions = ExecuteOptions & { archive?: EventArchive; eventTimeoutMs?: number };

/** Why a run of an event hunt did not read the archive: recorded as the run's error, so the history says so. */
const ARCHIVE_UNAVAILABLE = {
  lake_off: "the event archive is off (the telemetry lake is not configured), so the hunt could not run",
  no_reader: "the event archive cannot be read (the telemetry lake is on but its store has no reader)",
  busy: "the tenant already has its searches in flight, so the hunt did not read the archive; it runs again on the next schedule or on request",
} as const;

type HuntToRun = { id: string; tenantId: string; version: number; query: unknown };

/** The advisory lock key of a tenant's run count and insert (`runHuntWithinLimit`). */
const TENANT_RUNS_LOCK_KEY = 61_000_001;

/**
 * Runs a hunt and appends its HuntRun. A failing query (timeout, database error) is
 * recorded on the run, not thrown: the history says the hunt could not run, which is
 * itself worth knowing on a schedule.
 *
 * The run's row is written when it starts (`finishedAt` null) and completed when it
 * ends, so a run in flight is visible in the history and counted against the tenant's
 * allowance. A run whose server died is left with `finishedAt` null; it is never taken
 * for the previous run (see `newSince` below).
 */
export async function runHunt(
  db: Db,
  hunt: HuntToRun,
  trigger: RunTrigger,
  now: Date = new Date(),
  options: RunOptions = {}
): Promise<HuntRun> {
  const previous = await previousResultStart(db, hunt);
  const started = await insertRun(db, hunt, trigger, now);
  return finishRun(db, hunt, started, now, previous, options);
}

/**
 * Like `runHunt`, but starts the run only if `tenantId` has started fewer than `limit`
 * runs in the last minute, and returns null when it has. The check and the insert of the
 * run's row are one step under a per-tenant lock, so requests sent together cannot all
 * see "below the limit" and all run: the limit holds for parallel requests, not only for
 * runs chained one after another.
 */
export async function runHuntWithinLimit(
  db: Db,
  hunt: HuntToRun,
  trigger: RunTrigger,
  limit: number = MAX_RUNS_PER_TENANT_PER_MINUTE,
  now: Date = new Date(),
  options: RunOptions = {}
): Promise<HuntRun | null> {
  const previous = await previousResultStart(db, hunt);
  const started = await db.transaction(async (tx) => {
    // Serializes the count and the insert for this tenant only. Held until the
    // transaction ends, which is a few milliseconds: the search runs after it.
    await limitTransactionTime(tx, HUNT_TRANSACTION_TIMEOUT_MS);
    await takeTransactionLock(tx, TENANT_RUNS_LOCK_KEY, hunt.tenantId);
    if ((await runsStartedInLastMinute(tx, hunt.tenantId, now)) >= limit) return null;
    return insertRun(tx, hunt, trigger, now);
  });
  if (!started) return null;
  return finishRun(db, hunt, started, now, previous, options);
}

/**
 * The start of the previous run, the last one that produced a result: a run that is still going,
 * or that never finished, has nothing to compare with and must not move the baseline.
 */
async function previousResultStart(db: Db, hunt: HuntToRun): Promise<Date | null> {
  return (await findLatestResultRun(db, hunt))?.startedAt ?? null;
}

function runsStartedInLastMinute(tx: Tx, tenantId: string, now: Date): Promise<number> {
  return tx.$count(huntRuns, and(eq(huntRuns.tenantId, tenantId), gt(huntRuns.startedAt, new Date(now.getTime() - 60_000))));
}

/** Writes the run's row as it starts: `finishedAt` null, no result yet. */
async function insertRun(db: Executor, hunt: HuntToRun, trigger: RunTrigger, now: Date): Promise<HuntRun> {
  const [run] = await db
    .insert(huntRuns)
    .values({
      huntId: hunt.id,
      tenantId: hunt.tenantId,
      startedAt: now,
      queryVersion: hunt.version,
      query: hunt.query ?? {},
      sampleDetectionIds: [],
      trigger,
    })
    .returning();
  return run;
}

/** Runs the started run's query and records its result, or its failure, on its row. */
async function finishRun(db: Db, hunt: HuntToRun, started: HuntRun, now: Date, previous: Date | null, options: RunOptions): Promise<HuntRun> {
  try {
    // Validated here, inside the try, so one hunt whose stored query no longer parses
    // is a failed run in its history and not an error that stops the cron's batch.
    const data = await executeRun(db, hunt, now, previous, options);
    const run = await completeRun(db, started.id, data);
    // After the run is recorded. `notifyHuntNewMatches` does not throw: a notification problem
    // is logged, never a second (failed) run row for the same run (#863).
    await notifyHuntNewMatches(db, hunt, run);
    return run;
  } catch (error) {
    console.error("Hunt run failed:", hunt.id, error);
    return completeRun(db, started.id, { sampleDetectionIds: [], sampleEvents: [], error: describeRunError(error) });
  }
}

/** Marks the run finished now, with `result` written alongside. */
async function completeRun(db: Db, runId: string, result: Partial<typeof huntRuns.$inferInsert>): Promise<HuntRun> {
  const [run] = await db
    .update(huntRuns)
    .set({ finishedAt: new Date(), ...result })
    .where(eq(huntRuns.id, runId))
    .returning();
  if (!run) throw new Error(`hunt run ${runId} was deleted before it finished`);
  return run;
}

/**
 * Runs a hunt's query, over the detection store or the event archive, and returns the columns of the
 * run that hold its result. Validated here, so one hunt whose stored query no longer parses is a
 * failed run in its history; an archive that cannot be read is a `RunUnavailableError`.
 */
async function executeRun(db: Db, hunt: HuntToRun, now: Date, newSince: Date | null, options: RunOptions) {
  const query = parseSavedHuntQuery(hunt.query);
  if (!isEventQuery(query)) {
    const result = await executeHunt(db, hunt.tenantId, query, now, newSince, options);
    return { matchCount: result.matchCount, newMatchCount: result.newMatchCount, sampleDetectionIds: result.sample };
  }
  const outcome = await runEventHuntWithinLimit(db, options.archive ?? eventArchiveFromEnv(), hunt.tenantId, query, now, newSince, {
    timeoutMs: options.eventTimeoutMs,
    beforeRead: options.beforeQuery,
  });
  if (outcome.status !== "ok") throw new RunUnavailableError(ARCHIVE_UNAVAILABLE[outcome.status]);
  const r: EventHuntResult = outcome.result;
  return {
    matchCount: r.matchCount,
    newMatchCount: r.newMatchCount,
    sampleEvents: r.sample,
    truncated: r.truncated,
    incomplete: r.incomplete,
  };
}

/** Active scheduled hunts whose last run (any outcome) is older than their schedule, or that never ran. */
export async function dueHunts(db: Executor, now: Date = new Date()): Promise<Hunt[]> {
  const scheduled = await db
    .select()
    .from(hunts)
    .where(and(eq(hunts.active, true), isNotNull(hunts.scheduleMinutes)))
    .orderBy(asc(hunts.createdAt));
  if (scheduled.length === 0) return [];
  // One grouped query for every hunt's last run, not one per hunt.
  const lastRuns = await db
    .select({ huntId: huntRuns.huntId, lastStart: max(huntRuns.startedAt) })
    .from(huntRuns)
    .where(inArray(huntRuns.huntId, scheduled.map((h) => h.id)))
    .groupBy(huntRuns.huntId);
  const last = new Map(lastRuns.map((r) => [r.huntId, r.lastStart]));
  return scheduled.filter((hunt) => {
    const lastStart = last.get(hunt.id);
    const intervalMs = (hunt.scheduleMinutes as number) * 60_000;
    return !lastStart || now.getTime() - lastStart.getTime() >= intervalMs;
  });
}

/** Builds the ranking subquery `pruneHuntRuns` deletes from; it runs as part of the delete. */
const subquery = new QueryBuilder();

/**
 * Deletes all but the newest `keep` runs of every hunt; returns how many went. The ranking is
 * `row_number()`, a window function the query builder has no call for.
 */
export async function pruneHuntRuns(db: Executor, keep: number = HUNT_RUNS_KEPT): Promise<number> {
  const ranked = subquery
    .select({
      id: huntRuns.id,
      rank: sql<number>`row_number() over (partition by ${huntRuns.huntId} order by ${huntRuns.startedAt} desc, ${huntRuns.id})`.as("rank"),
    })
    .from(huntRuns)
    .as("ranked");
  const pruned = await db
    .delete(huntRuns)
    .where(inArray(huntRuns.id, subquery.select({ id: ranked.id }).from(ranked).where(gt(ranked.rank, keep))));
  return pruned.rowCount ?? 0;
}
