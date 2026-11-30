/**
 * Reads events back out of the telemetry lake (issue #77).
 *
 * A structured query, not SQL: a tenant, a range of UTC days, optionally event types and equality
 * filters on the typed columns, a row limit. It lists the partitions in range one day (and one type)
 * at a time, so a tenant's history outside the range is never listed (partition pruning is the path),
 * stops listing at {@link MAX_FILES} + 1 files, reads those with `hyparquet`
 * (pure JavaScript, so it runs in the server's Alpine image, where DuckDB's Node bindings have no
 * build, the lake design "Findings") and filters the rows.
 *
 * **Tenant isolation is structural, in two layers that do not depend on each other.** Every listing
 * is under `tenant=<id>/` for an id that passes a closed character set, and every key a listing
 * returns is parsed against the full layout and refused unless its tenant and day segments are the
 * ones asked for, so a store that answered a wider prefix, or a stray key, reads nothing. There is no
 * query language for a compiler bug to widen.
 *
 * It is bounded the way a search must be, listing included: at most {@link MAX_RANGE_DAYS} days,
 * {@link MAX_FILES} files listed and read, {@link MAX_ROWS} rows returned, and a result says when it
 * was cut. The listing is bounded because the writer makes a file per flush, so a tenant's prefix has
 * no ceiling: the reader is asked for at most the files still wanted (`list(prefix, { limit })`). The cost is a scan
 * of every file in range: this is the engine for a hunt over days on one tenant, not for the fleet's
 * volume. DuckDB stays the planned engine for that (not measured); the
 * result shape is what a hunt layer consumes, so the engine can change under it.
 *
 * Rows come back oldest first (by `ts`, then by file), or newest first with `order: "desc"`, and carry `event`, the event's source text as
 * ingest received it, never re-serialised.
 */

import { parquetMetadata, parquetReadObjects } from "hyparquet";
import { arrayBufferOf } from "@/lib/lake/bytes";
import { isNotFound, type LakeReader } from "@/lib/lake/store";

export const MAX_RANGE_DAYS = 366;
export const MAX_FILES = 2000;
/** Event types one query may name: each is listed on its own, per day. */
export const MAX_TYPES = 32;
export const DEFAULT_ROWS = 100;
export const MAX_ROWS = 1000;

/** The typed columns a query can test for equality, as the writer names them in the file. */
const EQUALITY_COLUMNS = {
  agentId: "agent_id",
  comm: "comm",
  path: "path",
  imagePath: "image_path",
  daddr: "daddr",
  query: "query",
  sha256: "sha256",
} as const;

export type LakeFilterName = keyof typeof EQUALITY_COLUMNS;

export interface LakeQuery {
  tenantId: string;
  /** First and last UTC day, `YYYY-MM-DD`, both included. */
  from: string;
  to: string;
  /** Event types (the `type=` segment). Absent: every type. */
  types?: string[];
  /** Exact matches, all of which must hold. `sha256` is compared in lowercase. */
  where?: Partial<Record<LakeFilterName, string>>;
  limit?: number;
  /**
   * "asc" (the default): the oldest rows of the range, oldest first. "desc": the newest rows, newest
   * first, so a hunt over a wide window sees what happened last, and `limit` cuts the oldest.
   */
  order?: "asc" | "desc";
  /**
   * Checked before each listing and before each file is read: an aborted signal ends the query by
   * throwing its reason, so a caller can bound the time. The signal also goes to the reader, which
   * abandons a request in flight (S3) and rejects with the same reason. A directory read may still
   * finish, so a caller that must not return late checks the signal again once the query returns.
   */
  signal?: AbortSignal;
  /**
   * Read the `event` column (the event's whole source text; the largest column). Default true. With
   * false the column is not read from the file at all (Parquet is columnar) and `event` is "": for a
   * caller that shows only the typed columns.
   */
  includeEvent?: boolean;
}

export interface LakeRow {
  type: string;
  date: string;
  agentId: string;
  ts: Date;
  /**
   * When the flush wrote the row to the archive. A file written before the column existed has none:
   * then it is `ts`, the best the file can say.
   */
  archivedAt: Date;
  comm: string | null;
  path: string | null;
  imagePath: string | null;
  daddr: string | null;
  query: string | null;
  sha256: string | null;
  /** The event as ingest received it. */
  event: string;
}

export interface LakeResult {
  rows: LakeRow[];
  /** More rows matched than `limit`. */
  truncated: boolean;
  /** Files whose partition fits the query, as far as the listing went (at most {@link MAX_FILES}), and how many of them were read. */
  filesMatched: number;
  filesRead: number;
  /**
   * Matching files beyond {@link MAX_FILES}. The listing stops at the first one more than the cap, so
   * this is 1 when `listingTruncated` and 0 otherwise: it says "at least one", not how many.
   */
  filesSkipped: number;
  /** The listing stopped at the cap: there are more matching files, and the answer is incomplete. */
  listingTruncated: boolean;
  /**
   * The event types that have at least one file in the range, sorted. A caller that named types can tell
   * a type the archive never saw (a misspelling) from one that has files but no matching row. Partial
   * when `listingTruncated`.
   */
  typesFound: string[];
}

/** A partition file, as listed. */
export interface PartitionFile {
  key: string;
  date: string;
  type: string;
}

const TENANT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TYPE = /^(?:[a-z][a-z0-9_]{0,63})$/;
const KEY = /^tenant=([A-Za-z0-9_-]+)\/date=(\d{4}-\d{2}-\d{2})\/type=([a-z][a-z0-9_]{0,63})\/[A-Za-z0-9_.-]+\.parquet$/;

function dayNumber(day: string): number {
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== day) throw new RangeError(`invalid day: ${JSON.stringify(day)}`);
  return Math.floor(ms / 86_400_000);
}

const COLUMNS = ["agent_id", "ts", "comm", "path", "image_path", "daddr", "query", "sha256", "event"];

function dayString(dayNumber: number): string {
  return new Date(dayNumber * 86_400_000).toISOString().slice(0, 10);
}

/** What {@link listPartitionFiles} lists: one tenant's days from `first` to `last`, and the bounds of the listing. */
export interface PartitionListing {
  tenantId: string;
  /** Day numbers (UTC), both included. */
  first: number;
  last: number;
  /** Event types to list, each under its own prefix; null for every type. */
  types: string[] | null;
  maxFiles: number;
  newestFirst?: boolean;
  signal?: AbortSignal;
}

/**
 * The partition files of one tenant from day number `first` to `last` (UTC, both included), listed
 * one day (and, when `types` is given, one type) at a time and never past `maxFiles`: the reader is
 * asked for at most the files still wanted plus one, so a tenant with a million files costs the
 * same as one with `maxFiles`. `truncated` is set when there was at least one more.
 *
 * Every key returned is checked against the layout, the tenant and the day that was asked for
 * (the second isolation layer), and a key that fails is ignored. Shared by {@link queryLake} and
 * {@link scanLake}. When `signal` is aborted the listing throws its reason before the next store call.
 */
export async function listPartitionFiles(
  reader: LakeReader,
  listing: PartitionListing
): Promise<{ files: PartitionFile[]; truncated: boolean }> {
  const { tenantId, maxFiles, signal } = listing;
  const files: PartitionFile[] = [];
  const wanted = listing.types === null ? null : Array.from(new Set(listing.types));
  for (const date of daysInListingOrder(listing)) {
    for (const prefix of partitionPrefixes(tenantId, date, wanted)) {
      // A listing is one store call per day and type (up to MAX_RANGE_DAYS x MAX_TYPES): check the deadline before each.
      signal?.throwIfAborted();
      for (const { key } of await reader.list(prefix, { limit: maxFiles + 1 - files.length, signal })) {
        const file = partitionFileOf(key, tenantId, date, wanted);
        if (file !== null) files.push(file);
      }
      if (files.length > maxFiles) return { files: files.slice(0, maxFiles), truncated: true };
    }
  }
  return { files, truncated: false };
}

/**
 * The days of a listing, oldest first, or newest first when the caller wants the newest rows: the
 * listing stops at the cap, so the direction decides which files a capped query keeps.
 */
function daysInListingOrder({ first, last, newestFirst = false }: PartitionListing): string[] {
  const days: string[] = [];
  for (let n = 0; n <= last - first; n++) days.push(dayString(newestFirst ? last - n : first + n));
  return days;
}

function partitionPrefixes(tenantId: string, date: string, wanted: string[] | null): string[] {
  const under = `tenant=${tenantId}/date=${date}/`;
  return wanted === null ? [under] : wanted.map((type) => `${under}type=${type}/`);
}

/** The second layer: whatever the store listed, only this tenant's well-formed keys of this day (and of a wanted type) are read. */
function partitionFileOf(key: string, tenantId: string, date: string, wanted: string[] | null): PartitionFile | null {
  const m = KEY.exec(key);
  if (m === null || m[1] !== tenantId || m[2] !== date) return null;
  if (wanted !== null && !wanted.includes(m[3])) return null;
  return { key, date, type: m[3] };
}

/** The tenant, days and types every read of the lake is held to, a scan as much as a query. */
function checkScope(q: { tenantId: string; from: string; to: string; types?: string[] }) {
  if (!TENANT_ID.test(q.tenantId)) throw new RangeError("invalid tenant id");
  const { first, last } = checkDays(q.from, q.to);
  checkTypes(q.types ?? []);
  return { first, last, types: q.types === undefined ? null : q.types };
}

function checkDays(from: string, to: string): { first: number; last: number } {
  if (!DAY.test(from) || !DAY.test(to)) throw new RangeError("from and to must be YYYY-MM-DD days");
  const first = dayNumber(from);
  const last = dayNumber(to);
  if (last < first) throw new RangeError("to is before from");
  if (last - first + 1 > MAX_RANGE_DAYS) throw new RangeError(`a query spans at most ${MAX_RANGE_DAYS} days`);
  return { first, last };
}

function checkTypes(types: string[]): void {
  for (const type of types) if (!TYPE.test(type)) throw new RangeError(`invalid event type: ${JSON.stringify(type)}`);
  if (types.length > MAX_TYPES) throw new RangeError(`a query names at most ${MAX_TYPES} event types`);
}

/** How a file's rows are read: the typed-column equalities they must pass (ANDed), whether `event` is read, the deadline. */
interface RowReading {
  tests: [string, string][];
  withEvent: boolean;
  signal?: AbortSignal;
}

/** One file's rows that pass the reading's tests. */
async function readPartition(reader: LakeReader, file: PartitionFile, reading: RowReading): Promise<LakeRow[]> {
  const buffer = arrayBufferOf(await reader.get(file.key, { signal: reading.signal }));
  const records = (await parquetReadObjects({ file: buffer, columns: columnsToRead(buffer, reading.withEvent) })) as Record<string, unknown>[];
  return records
    .filter((r) => reading.tests.every(([column, value]) => r[column] === value))
    .map((r) => partitionRow(r, file, reading.withEvent));
}

function columnsToRead(buffer: ArrayBuffer, withEvent: boolean): string[] {
  // `archived_at` is read only from a file that has it: asking `hyparquet` for a column the file lacks throws.
  const hasArchivedAt = parquetMetadata(buffer).schema.some((element) => element.name === "archived_at");
  const wanted = [...COLUMNS, ...(hasArchivedAt ? ["archived_at"] : [])];
  return withEvent ? wanted : wanted.filter((c) => c !== "event");
}

function textOrNull(value: unknown): string | null {
  return (value as string | null) ?? null;
}

function partitionRow(r: Record<string, unknown>, file: PartitionFile, withEvent: boolean): LakeRow {
  const ts = r.ts instanceof Date ? r.ts : new Date(Number(r.ts));
  return {
    type: file.type,
    date: file.date,
    agentId: String(r.agent_id),
    ts,
    archivedAt: r.archived_at instanceof Date ? r.archived_at : ts,
    comm: textOrNull(r.comm),
    path: textOrNull(r.path),
    imagePath: textOrNull(r.image_path),
    daddr: textOrNull(r.daddr),
    query: textOrNull(r.query),
    sha256: textOrNull(r.sha256),
    event: withEvent ? String(r.event) : "",
  };
}

/**
 * {@link readPartition} for a file the listing returned, following a compaction. The compactor
 * deletes the inputs it has merged, so a key can be gone between the listing and the read; its rows
 * are then in the merged file, which the listing may not have had. A vanished file is not an error:
 * the partition is listed again and the files not yet read (`seen` holds every key this query has
 * listed or read) are read in its place. A key that vanishes again is skipped.
 */
async function readListed(reader: LakeReader, file: PartitionFile, seen: Set<string>, reading: RowReading): Promise<LakeRow[]> {
  try {
    return await readPartition(reader, file, reading);
  } catch (e) {
    if (!isNotFound(e)) throw e;
  }
  return readRelisted(reader, file, seen, reading);
}

/** The rows of the files of `file`'s partition that `seen` does not hold, listed again. */
async function readRelisted(reader: LakeReader, file: PartitionFile, seen: Set<string>, reading: RowReading): Promise<LakeRow[]> {
  const self = KEY.exec(file.key);
  if (self === null) return [];
  const rows: LakeRow[] = [];
  reading.signal?.throwIfAborted();
  for (const { key } of await reader.list(file.key.slice(0, file.key.lastIndexOf("/") + 1), { signal: reading.signal })) {
    // Same second layer as the listing: this tenant, this day, this type.
    if (!isSamePartition(KEY.exec(key), self) || seen.has(key)) continue;
    seen.add(key);
    rows.push(...(await readIfPresent(reader, { key, date: file.date, type: file.type }, reading)));
  }
  return rows;
}

function isSamePartition(key: RegExpExecArray | null, self: RegExpExecArray): boolean {
  return key !== null && key[1] === self[1] && key[2] === self[2] && key[3] === self[3];
}

async function readIfPresent(reader: LakeReader, file: PartitionFile, reading: RowReading): Promise<LakeRow[]> {
  try {
    return await readPartition(reader, file, reading);
  } catch (e) {
    if (!isNotFound(e)) throw e;
    return [];
  }
}

export interface LakeScan {
  tenantId: string;
  from: string;
  to: string;
  types?: string[];
  /** Files listed and read at most; a scan that hits it says so in `listingTruncated`. Default {@link MAX_SCAN_FILES}. */
  maxFiles?: number;
}

export interface LakeScanResult {
  filesMatched: number;
  filesRead: number;
  /** Matching files beyond `maxFiles`: 1 when `listingTruncated` ("at least one", the listing stops there), else 0. */
  filesSkipped: number;
  /** The listing stopped at `maxFiles`: the scan saw only part of the range. */
  listingTruncated: boolean;
}

/** Files one {@link scanLake} reads by default. A query stops at {@link MAX_FILES}; a scan is a background job and reads more. */
export const MAX_SCAN_FILES = 50_000;

/**
 * Reads every row of a tenant's files in range, one file at a time, in day then key order (not
 * `ts` order within a day), handing each file's rows to `onFile` and keeping none. The same scope
 * checks, the same bounded listing and the same two isolation layers as {@link queryLake}, but no row
 * limit: the caller folds the rows as they come, so memory is one file, not the range. This is what
 * a rebuild reads with; {@link queryLake}'s 1000 rows per call cannot, one host's day being far more.
 *
 * @throws RangeError for a tenant id, day, range or type the scan cannot take.
 */
export async function scanLake(
  reader: LakeReader,
  q: LakeScan,
  onFile: (rows: LakeRow[], file: { date: string; type: string; key: string }) => void | Promise<void>
): Promise<LakeScanResult> {
  const { first, last, types } = checkScope(q);
  const maxFiles = q.maxFiles ?? MAX_SCAN_FILES;
  if (!Number.isInteger(maxFiles) || maxFiles < 1) throw new RangeError("maxFiles must be a positive integer");
  const listed = await listPartitionFiles(reader, { tenantId: q.tenantId, first, last, types, maxFiles });
  const seen = new Set(listed.files.map((f) => f.key));
  const reading: RowReading = { tests: [], withEvent: true };
  for (const file of listed.files) await onFile(await readListed(reader, file, seen, reading), file);
  return { filesMatched: listed.files.length, filesRead: listed.files.length, filesSkipped: listed.truncated ? 1 : 0, listingTruncated: listed.truncated };
}

/** @throws RangeError for an order other than "asc" or "desc". Returns whether the newest rows come first. */
function checkOrder(order: LakeQuery["order"]): boolean {
  if (order !== undefined && order !== "asc" && order !== "desc") throw new RangeError('order must be "asc" or "desc"');
  return order === "desc";
}

function checkLimit(limit: number | undefined): number {
  const rows = limit ?? DEFAULT_ROWS;
  if (!Number.isInteger(rows) || rows < 1 || rows > MAX_ROWS) throw new RangeError(`limit must be 1 to ${MAX_ROWS}`);
  return rows;
}

/** The `[column, value]` pairs a query's filters test, as the file names the columns. */
function equalityTests(where: LakeQuery["where"]): [string, string][] {
  const tests: [string, string][] = [];
  for (const [name, value] of Object.entries(where ?? {})) {
    if (!(name in EQUALITY_COLUMNS)) throw new RangeError(`unknown filter: ${JSON.stringify(name)}`);
    if (typeof value !== "string") throw new RangeError(`filter ${name} must be a string`);
    tests.push([EQUALITY_COLUMNS[name as LakeFilterName], name === "sha256" ? value.toLowerCase() : value]);
  }
  return tests;
}

/**
 * Sorts the listed files in place by day, then key; reversed for "desc". The listing already walked
 * the days in the order the query wants rows (newest first for "desc"), so the files kept are the ones
 * that order reads first.
 */
function sortForReading(files: PartitionFile[], newestFirst: boolean): void {
  files.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : a.key < b.key ? -1 : 1));
  if (newestFirst) files.reverse();
}

/** Runs of consecutive files of the same day, in order. */
function consecutiveDays(files: PartitionFile[]): PartitionFile[][] {
  const days: PartitionFile[][] = [];
  for (const file of files) {
    const current = days[days.length - 1];
    if (current !== undefined && current[0].date === file.date) current.push(file);
    else days.push([file]);
  }
  return days;
}

/** Appends rows to `rows` until it holds `limit`; true when a row was left out. */
function takeUpTo(rows: LakeRow[], candidates: LakeRow[], limit: number): boolean {
  for (const row of candidates) {
    if (rows.length === limit) return true;
    rows.push(row);
  }
  return false;
}

/**
 * The rows of `files`, one day at a time: a day's matches are ordered by ts before they count against
 * the limit, so the limit keeps the rows the order reads first (the newest for "desc", the oldest for
 * "asc") and never cuts a day in file order.
 */
async function readRowsByDay(
  reader: LakeReader,
  files: PartitionFile[],
  reading: RowReading,
  order: { limit: number; newestFirst: boolean }
): Promise<{ rows: LakeRow[]; truncated: boolean; filesRead: number }> {
  const seen = new Set(files.map((f) => f.key));
  const rows: LakeRow[] = [];
  let truncated = false;
  let filesRead = 0;
  for (const dayFiles of consecutiveDays(files)) {
    if (truncated) break;
    const day: LakeRow[] = [];
    for (const file of dayFiles) {
      reading.signal?.throwIfAborted();
      filesRead++;
      day.push(...(await readListed(reader, file, seen, reading)));
    }
    day.sort((a, b) => (order.newestFirst ? b.ts.getTime() - a.ts.getTime() : a.ts.getTime() - b.ts.getTime()));
    truncated = takeUpTo(rows, day, order.limit);
  }
  return { rows, truncated, filesRead };
}

/**
 * Runs a query.
 *
 * @throws RangeError for a tenant id, day, range, type, filter name or limit the query cannot take.
 */
export async function queryLake(reader: LakeReader, q: LakeQuery): Promise<LakeResult> {
  const { first, last, types } = checkScope(q);
  const newestFirst = checkOrder(q.order);
  const limit = checkLimit(q.limit);
  const tests = equalityTests(q.where);
  const listed = await listPartitionFiles(reader, { tenantId: q.tenantId, first, last, types, maxFiles: MAX_FILES, newestFirst, signal: q.signal });
  const files = listed.files;
  const typesFound = Array.from(new Set(files.map((f) => f.type))).sort();
  sortForReading(files, newestFirst);
  const reading: RowReading = { tests, withEvent: q.includeEvent !== false, signal: q.signal };
  const { rows, truncated, filesRead } = await readRowsByDay(reader, files, reading, { limit, newestFirst });
  return { rows, truncated, filesMatched: files.length, filesRead, filesSkipped: listed.truncated ? 1 : 0, listingTruncated: listed.truncated, typesFound };
}
