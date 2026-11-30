import { and, desc, eq, exists, gte, ilike, inArray, lt, or, type SQL } from "drizzle-orm";
import { QueryBuilder, type PgColumn } from "drizzle-orm/pg-core";
import type { Db, Tx } from "@/lib/db";
import { containsPattern, isStatementTimeout } from "@/lib/db/errors";
import { limitTransactionTime, tryTransactionLock } from "@/lib/db/locks";
import { cases, detections } from "@/lib/db/schema";
import { HUNT_STATEMENT_TIMEOUT_MS, parseHuntQuery, type HuntQuery } from "@/lib/hunt/hunt";
import { huntConditions, matchesAnyTechnique, type ExecuteOptions } from "@/lib/hunt/detection-hunt";
import {
  HuntValidationError,
  enumListField,
  expectKind,
  expectVersion,
  fail,
  lastHoursField,
  queryRecord,
  severitiesField,
  techniquesField,
  textField,
  type Severity,
} from "@/lib/hunt/fields";
import { parseEventQuery, type EventQuery } from "@/lib/hunt/events";
import { DETECTION_TITLE_MAX } from "@/lib/detections/view";

/**
 * Ad-hoc search over the detection and case store (#61). The raw event archive is a
 * third source with its own page and runner, `lib/hunt/events-search.ts` (#933): it shares this
 * file's admission (`admitSearch`), request parsing and failure mapping, not its transaction.
 *
 * The same structured, tenant-scoped queries as a saved hunt, run once and read back as rows
 * instead of counts: an analyst can look at what a hunt matches before saving it, and at what a
 * saved hunt matches now. Read-only. Both sources here are Postgres tables.
 */

/** Rows per page. */
export const SEARCH_PAGE_SIZE = 50;
/** Searches a tenant may have in flight, across every server instance (see `searchWithinLimit`). */
export const MAX_CONCURRENT_SEARCHES_PER_TENANT = 2;

export const CASE_STATUSES = ["open", "investigating", "resolved", "false_positive"] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
/**
 * The statuses of a case somebody is still dealing with. `Case.status` is a plain string column,
 * so `satisfies` is what makes a typo here a compile error instead of a lookup that silently
 * matches nothing. A status of `CASE_STATUSES` that is not listed here is closed.
 */
export const ACTIVE_CASE_STATUSES = ["open", "investigating"] as const satisfies readonly CaseStatus[];
export const CASE_QUERY_VERSION = 1;

/** A query over cases: the window is on the case's creation time. */
export type CaseQuery = {
  kind: "cases";
  version: typeof CASE_QUERY_VERSION;
  lastHours: number;
  severities?: Severity[];
  statuses?: CaseStatus[];
  /** Cases with at least one detection of these ATT&CK ids (`T1059` also matches `T1059.xxx`). */
  techniques?: string[];
  /** Case-insensitive substring of the title or the description. */
  text?: string;
};

export type SearchRequest =
  | { source: "detections"; query: HuntQuery; cursor?: string }
  | { source: "cases"; query: CaseQuery; cursor?: string };

/** A search of the event archive: one page, no cursor (see `lib/hunt/events-search.ts`). */
export type EventSearchRequest = { source: "events"; query: EventQuery };

export type DetectionRow = {
  id: string;
  timestamp: string;
  technique: string;
  severity: string;
  agentId: string;
  caseId: string | null;
  caseTitle: string | null;
  /**
   * The detection's rule title when its `meta` has one (`parseDetectionPayload` stores a structured
   * detection's `title` there, and its first triggering event in `event`); never anything read from
   * the event.
   */
  title: string | null;
};

export type CaseRow = {
  id: string;
  title: string;
  severity: string;
  status: string;
  createdAt: string;
  detectionCount: number;
};

export type SearchPage =
  | { source: "detections"; rows: DetectionRow[]; nextCursor: string | null; total: number | null }
  | { source: "cases"; rows: CaseRow[]; nextCursor: string | null; total: number | null };

/** Validates untrusted JSON as a `CaseQuery` and returns it normalized; throws `HuntValidationError`. */
export function parseCaseQuery(input: unknown): CaseQuery {
  const raw = queryRecord(input, ["kind", "version", "lastHours", "severities", "statuses", "techniques", "text"]);
  expectKind(raw.kind, "cases");
  expectVersion(raw.version, CASE_QUERY_VERSION);
  const query: CaseQuery = { kind: "cases", version: CASE_QUERY_VERSION, lastHours: lastHoursField(raw.lastHours) };
  if (raw.severities !== undefined) query.severities = severitiesField(raw.severities);
  if (raw.statuses !== undefined) query.statuses = enumListField(raw.statuses, "statuses", CASE_STATUSES, "a case status");
  if (raw.techniques !== undefined) query.techniques = techniquesField(raw.techniques);
  if (raw.text !== undefined) query.text = textField(raw.text);
  return query;
}

/** Validates the body of `POST /api/hunts/search`; throws `HuntValidationError`. */
export function parseSearchRequest(body: unknown): SearchRequest | EventSearchRequest {
  const raw = searchRequestRecord(body);
  const source = searchSource(raw.source);
  if (source === "events") return { source, query: eventSearchQuery(raw) };
  const cursor = searchCursor(raw.cursor);
  return source === "cases"
    ? { source, query: parseCaseQuery(raw.query), cursor }
    : { source, query: parseHuntQuery(raw.query), cursor };
}

const SEARCH_REQUEST_FIELDS = ["source", "query", "cursor"];
type SearchSource = (SearchRequest | EventSearchRequest)["source"];

function searchRequestRecord(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) fail("body must be an object");
  const raw = body as Record<string, unknown>;
  for (const key of Object.keys(raw)) if (!SEARCH_REQUEST_FIELDS.includes(key)) fail(`unknown field "${key}"`);
  return raw;
}

function searchSource(value: unknown): SearchSource {
  const source = value ?? "detections";
  if (source !== "detections" && source !== "cases" && source !== "events") fail('source must be "detections", "cases" or "events"');
  return source;
}

function eventSearchQuery(raw: Record<string, unknown>): EventQuery {
  // One page of the newest events: a cursor over the archive is not built, so a request for one is refused, not ignored.
  if (raw.cursor !== undefined && raw.cursor !== null) fail("the events source has no cursor: narrow the window or add a filter");
  return parseEventQuery(raw.query);
}

function searchCursor(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") fail("cursor must be a string");
  decodeCursor(value);
  return value;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A page boundary: the last row's time and id, opaque to the client. */
export function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`, "utf8").toString("base64url");
}

/** Throws `HuntValidationError` for anything `encodeCursor` could not have produced. */
export function decodeCursor(cursor: string): { at: Date; id: string } {
  let text: string;
  try {
    text = Buffer.from(cursor, "base64url").toString("utf8");
  } catch {
    return fail("cursor is not valid");
  }
  const [iso, id, extra] = text.split("|");
  if (extra !== undefined || !iso || !id || !ISO_RE.test(iso) || !ID_RE.test(id)) fail("cursor is not valid");
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) fail("cursor is not valid");
  return { at, id };
}

/** The advisory lock key of a tenant's search slots (`admitSearch`). */
const SEARCH_SLOT_LOCK_KEY = 61_000_002;

/** Builds the subqueries a statement embeds; they run as part of that statement, on its client. */
const subquery = new QueryBuilder();

/** The WHERE conditions of a case query, always including the tenant and the window. */
export function caseConditions(tenantId: string, query: CaseQuery, now: Date): SQL[] {
  const since = new Date(now.getTime() - query.lastHours * 3_600_000);
  const conditions = [eq(cases.tenantId, tenantId), gte(cases.createdAt, since)];
  if (query.severities) conditions.push(inArray(cases.severity, query.severities));
  if (query.statuses) conditions.push(inArray(cases.status, query.statuses));
  if (query.techniques) conditions.push(exists(caseDetectionsOf(tenantId, query.techniques)));
  if (query.text) conditions.push(textInTitleOrDescription(query.text));
  return conditions;
}

/** The case's detections of one of `techniques`. */
function caseDetectionsOf(tenantId: string, techniques: readonly string[]) {
  return subquery
    .select({ id: detections.id })
    .from(detections)
    .where(and(eq(detections.caseId, cases.id), eq(detections.tenantId, tenantId), matchesAnyTechnique(detections.technique, techniques)));
}

function textInTitleOrDescription(text: string): SQL {
  const pattern = containsPattern(text);
  const clause = or(ilike(cases.title, pattern), ilike(cases.description, pattern));
  if (!clause) throw new RangeError("a text filter has two columns to match");
  return clause;
}

/** Test seams, as for `executeHunt`: a shorter statement timeout, and SQL to run first. */
export type SearchOptions = ExecuteOptions;

export type SearchOutcome = { status: "ok"; page: SearchPage } | { status: "busy" };

/**
 * Takes one of the tenant's `MAX_CONCURRENT_SEARCHES_PER_TENANT` slots, without waiting: a
 * transaction-scoped advisory lock in Postgres, so the bound holds across server instances and frees
 * itself when the transaction ends, however it ends. False when none is free. Every source takes
 * its slot here, so an archive scan counts against the same two as a detection search.
 */
export async function admitSearch(tx: Tx, tenantId: string): Promise<boolean> {
  for (let slot = 0; slot < MAX_CONCURRENT_SEARCHES_PER_TENANT; slot++) {
    if (await tryTransactionLock(tx, SEARCH_SLOT_LOCK_KEY, `${tenantId}:${slot}`)) return true;
  }
  return false;
}

/**
 * Runs one page of a search for `tenantId` as of `now`, inside a transaction with the hunt
 * statement timeout, so a costly `text` scan is cancelled instead of holding the database.
 *
 * A tenant may have `MAX_CONCURRENT_SEARCHES_PER_TENANT` searches in flight: each takes one of that
 * many transaction-scoped advisory locks without waiting, and a search that finds none free is
 * `busy` (the API answers 429). The lock lives in Postgres, so the bound holds across server
 * instances, and it frees itself when the transaction ends, however it ends. The count of the
 * first page is part of the same search, not a second one.
 */
export async function searchWithinLimit(
  db: Db,
  tenantId: string,
  request: SearchRequest,
  now: Date = new Date(),
  options: SearchOptions = {}
): Promise<SearchOutcome> {
  const after = request.cursor ? decodeCursor(request.cursor) : null;
  return db.transaction(async (tx) => {
    await limitTransactionTime(tx, options.statementTimeoutMs ?? HUNT_STATEMENT_TIMEOUT_MS);
    if (!(await admitSearch(tx, tenantId))) return { status: "busy" } as const;
    await options.beforeQuery?.(tx);
    const page =
      request.source === "detections"
        ? await detectionPage(tx, tenantId, request.query, now, after)
        : await casePage(tx, tenantId, request.query, now, after);
    return { status: "ok", page } as const;
  });
}

type Cursor = { at: Date; id: string } | null;

/** The rows after `cursor` in `(at desc, id desc)` order: `(at, id) < (cursor.at, cursor.id)`. */
function before(at: PgColumn, id: PgColumn, cursor: Cursor): SQL | undefined {
  return cursor ? or(lt(at, cursor.at), and(eq(at, cursor.at), lt(id, cursor.id))) : undefined;
}

/** The rule title a detection's `meta` carries, when it is a string. */
function titleOf(meta: unknown): string | null {
  if (typeof meta !== "object" || meta === null || !("title" in meta)) return null;
  return typeof meta.title === "string" ? meta.title : null;
}

async function detectionPage(tx: Tx, tenantId: string, query: HuntQuery, now: Date, after: Cursor): Promise<SearchPage> {
  const matching = and(...huntConditions(tenantId, query, now));
  const total = after ? null : await tx.$count(detections, matching);
  const found = await tx
    .select({
      id: detections.id,
      timestamp: detections.timestamp,
      technique: detections.technique,
      severity: detections.severity,
      agentId: detections.agentId,
      caseId: detections.caseId,
      meta: detections.meta,
    })
    .from(detections)
    .where(and(matching, before(detections.timestamp, detections.id, after)))
    .orderBy(desc(detections.timestamp), desc(detections.id))
    .limit(SEARCH_PAGE_SIZE + 1);
  const more = found.length > SEARCH_PAGE_SIZE;
  const rows = found.slice(0, SEARCH_PAGE_SIZE);
  const titles = await caseTitles(tx, tenantId, rows.map((r) => r.caseId));
  const last = rows[rows.length - 1];
  return {
    source: "detections",
    total,
    nextCursor: more && last ? encodeCursor(last.timestamp, last.id) : null,
    rows: rows.map((r) => {
      const title = titleOf(r.meta);
      return {
        id: r.id,
        timestamp: r.timestamp.toISOString(),
        technique: r.technique,
        severity: r.severity,
        agentId: r.agentId,
        caseId: r.caseId,
        caseTitle: r.caseId ? (titles.get(r.caseId) ?? null) : null,
        title: title ? title.slice(0, DETECTION_TITLE_MAX) : null,
      };
    }),
  };
}

/** The titles of the tenant's cases among `caseIds`, by id. */
async function caseTitles(tx: Tx, tenantId: string, caseIds: (string | null)[]): Promise<Map<string, string>> {
  const ids = Array.from(new Set(caseIds.filter((id): id is string => id !== null)));
  if (ids.length === 0) return new Map();
  const found = await tx
    .select({ id: cases.id, title: cases.title })
    .from(cases)
    .where(and(inArray(cases.id, ids), eq(cases.tenantId, tenantId)));
  return new Map(found.map((c) => [c.id, c.title]));
}

async function casePage(tx: Tx, tenantId: string, query: CaseQuery, now: Date, after: Cursor): Promise<SearchPage> {
  const matching = and(...caseConditions(tenantId, query, now));
  const total = after ? null : await tx.$count(cases, matching);
  const found = await tx
    .select({
      id: cases.id,
      title: cases.title,
      severity: cases.severity,
      status: cases.status,
      createdAt: cases.createdAt,
      detectionCount: tx.$count(detections, and(eq(detections.caseId, cases.id), eq(detections.tenantId, tenantId))),
    })
    .from(cases)
    .where(and(matching, before(cases.createdAt, cases.id, after)))
    .orderBy(desc(cases.createdAt), desc(cases.id))
    .limit(SEARCH_PAGE_SIZE + 1);
  const more = found.length > SEARCH_PAGE_SIZE;
  const rows = found.slice(0, SEARCH_PAGE_SIZE);
  const last = rows[rows.length - 1];
  return {
    source: "cases",
    total,
    nextCursor: more && last ? encodeCursor(last.createdAt, last.id) : null,
    rows: rows.map((r) => ({
      id: r.id,
      title: r.title,
      severity: r.severity,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      detectionCount: r.detectionCount,
    })),
  };
}

/** The HTTP status and message a failed search maps to; only messages this module wrote reach the client. */
export function searchFailure(error: unknown): { status: number; message: string } {
  if (error instanceof HuntValidationError) return { status: 400, message: error.message };
  // The archive search has no statement to cancel: its deadline is an AbortSignal, whose reason is a TimeoutError.
  if (isStatementTimeout(error) || (error instanceof Error && error.name === "TimeoutError")) {
    return { status: 504, message: "the search exceeded its time limit and was cancelled" };
  }
  return { status: 500, message: "Internal server error" };
}
