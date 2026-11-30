import { isStatementTimeout } from "@/lib/db/errors";
import {
  HuntValidationError,
  MAX_WINDOW_HOURS,
  checkedList,
  expectVersion,
  lastHoursField,
  queryRecord,
  severitiesField,
  techniquesField,
  textField,
  type Severity,
} from "@/lib/hunt/fields";

export {
  HuntValidationError,
  MAX_TECHNIQUES,
  MAX_TEXT_LENGTH,
  MAX_WINDOW_HOURS,
  MIN_TEXT_LENGTH,
  SEVERITIES,
  type Severity,
} from "@/lib/hunt/fields";

/**
 * Saved hunts (issue #61).
 *
 * A hunt's `query` is a structured `HuntQuery`, never SQL. It is validated on every
 * write and compiled to query-builder conditions in `lib/hunt/detection-hunt.ts`, scoped to one
 * tenant, so a hunt cannot name a table, a column or another tenant. Slice 1 searches the detection store only;
 * the raw event archive (`server/datalake`) is a later `version` of the query.
 *
 * Client components import this file (the form, `lib/hunt/view.ts`), so it must not reach
 * server-only code: the database schema and client (`node:crypto`, `pg`), so the query's
 * execution lives in `lib/hunt/detection-hunt.ts`; running a hunt and recording its history live
 * in `lib/hunt/runner.ts`, which reaches the notification outbox (`node:crypto`). `tests/unit/client-bundle-imports.test.ts`
 * enforces it (#926).
 */

export const HUNT_QUERY_VERSION = 1;
export const MAX_AGENT_IDS = 50;
/** Newest matching detection ids a run keeps. */
export const HUNT_SAMPLE_SIZE = 100;
/** Runs kept per hunt; older ones are pruned by the cron. */
export const HUNT_RUNS_KEPT = 100;
/** A run that takes longer than this is cancelled by Postgres and recorded as failed. */
export const HUNT_STATEMENT_TIMEOUT_MS = 10_000;
/**
 * The time limit of a run's start (the tenant's run lock, the count and the insert), and the unit
 * `RUNNING_GRACE_MS` reckons a run's phases in: a little longer than the search's own statement
 * timeout.
 */
export const HUNT_TRANSACTION_TIMEOUT_MS = HUNT_STATEMENT_TIMEOUT_MS + 2_000;
/** Runs a tenant may start per minute, manual and scheduled together. */
export const MAX_RUNS_PER_TENANT_PER_MINUTE = 20;
/** Shortest schedule (minutes) and longest (a week). */
export const MIN_SCHEDULE_MINUTES = 5;
export const MAX_SCHEDULE_MINUTES = 7 * 24 * 60;

export type HuntQuery = {
  version: typeof HUNT_QUERY_VERSION;
  /** Look back this many hours from the run's start, so a scheduled hunt keeps meaning "recently". */
  lastHours: number;
  /** ATT&CK ids: `T1059` matches `T1059` and every `T1059.xxx`; `T1059.001` only itself. */
  techniques?: string[];
  severities?: Severity[];
  agentIds?: string[];
  /** Case-insensitive substring of the detection's stored event JSON. */
  text?: string;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validates untrusted JSON as a `HuntQuery` and returns it normalized; throws `HuntValidationError`. */
export function parseHuntQuery(input: unknown): HuntQuery {
  const raw = queryRecord(input, ["version", "lastHours", "techniques", "severities", "agentIds", "text"]);
  expectVersion(raw.version, HUNT_QUERY_VERSION);
  const query: HuntQuery = { version: HUNT_QUERY_VERSION, lastHours: lastHoursField(raw.lastHours) };
  if (raw.techniques !== undefined) query.techniques = techniquesField(raw.techniques);
  if (raw.severities !== undefined) query.severities = severitiesField(raw.severities);
  if (raw.agentIds !== undefined) {
    query.agentIds = checkedList(raw.agentIds, "agentIds", MAX_AGENT_IDS, (id) => UUID_RE.test(id), (id) => `"${id}" is not an agent id`);
  }
  if (raw.text !== undefined) query.text = textField(raw.text);
  return query;
}

/** A run that could not start its read for a reason the analyst can act on (the archive is off, its searches are busy): the message is written by this code and is shown as it is. */
export class RunUnavailableError extends Error {}

/**
 * What a failed run stores and the API returns. Only messages this module wrote are
 * passed through; anything else (a database error can carry the failed query, table names and
 * connection details) becomes a generic line and goes to the server log instead.
 */
export function describeRunError(error: unknown): string {
  if (error instanceof HuntValidationError || error instanceof RunUnavailableError) return error.message;
  // An archive read has no SQL statement to cancel: its deadline is an AbortSignal that throws a TimeoutError.
  if (isStatementTimeout(error) || (error instanceof Error && error.name === "TimeoutError")) {
    return "the search exceeded its time limit and was cancelled";
  }
  return "the run failed (see the server log)";
}
