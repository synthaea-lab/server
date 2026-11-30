import { randomUUID } from "node:crypto";
import { parquetWriteBuffer } from "hyparquet-writer";
import { asc, count, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Db, Executor, Tx } from "@/lib/db";
import { limitTransactionTime, tryTransactionLock } from "@/lib/db/locks";
import { lakeBatches, tenants } from "@/lib/db/schema";
import { eventTime } from "@/lib/ingest/event-time";
import type { LakeStore } from "@/lib/lake/store";

export { eventSources } from "@/lib/lake/event-sources";

type LakeBatch = typeof lakeBatches.$inferSelect;

/**
 * The telemetry lake's write path (issue #77, section 3): ingest queues each accepted
 * batch in Postgres (`LakeBatch`), and `drainLakeQueue` turns the queue into Parquet files laid
 * out `tenant=<id>/date=<YYYY-MM-DD>/type=<event_type>/<flush>.parquet`, one file per
 * (tenant, day, type) per drain.
 *
 * Exactly once into the files, across a crash (#1093): a drain first assigns the oldest unassigned
 * batches to one `flushId`, committed before any file is written, then writes the flush under names
 * built from that id and deletes its batches. A crash between the writes and the delete leaves the
 * batches under their id, and the retry writes the same files, same names, same events: it replaces,
 * it does not add. A batch that arrives meanwhile joins a different flush. Not covered: the same
 * event sent twice by the agent (a lost `2xx`), which ingest accepts twice; and files written by a
 * drain before this assignment existed, which nothing removes.
 *
 * The event text a queued batch carries comes from `eventSources` (`event-sources.ts`).
 */

/** How many queued batches one drain takes (an agent batch is at most 1000 events, usually 100). */
export const DEFAULT_MAX_BATCHES = 200;

/** Bounds a typed column so an attacker-chosen path or name cannot bloat a file; the whole event stays in `event`. */
const MAX_COLUMN_LENGTH = 1024;

/** The `type=` path segment. An event's type is agent-supplied text and must not shape a path. */
const TYPE_SEGMENT = /^[a-z][a-z0-9_]{0,63}$/;

const SHA256 = /^[0-9a-f]{64}$/;

/** An event whose type is not a safe path segment lands here; its real type stays in the event. */
export const OTHER_TYPE = "other";

export function typeSegment(type: unknown): string {
  return typeof type === "string" && TYPE_SEGMENT.test(type) ? type : OTHER_TYPE;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether the UTC day `day` (`YYYY-MM-DD`) is `retentionDays` or more old at `now`: the retention
 * job deletes such a partition whole, and the writer must not put a file into it. An
 * unparseable day is never expired.
 */
export function isPastRetention(day: string, retentionDays: number, now: Date): boolean {
  const at = Date.parse(`${day}T00:00:00.000Z`);
  if (Number.isNaN(at)) return false;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((today - at) / DAY_MS) >= retentionDays;
}

/** The UTC day, as the `date=` segment. */
export function dayOf(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export function lakeKey(tenantId: string, day: string, type: string, flushId: string): string {
  return `tenant=${tenantId}/date=${day}/type=${type}/${flushId}.parquet`;
}

function column(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value.slice(0, MAX_COLUMN_LENGTH) : null;
}

/** One event as the file holds it: a few typed columns, and the whole event. */
export type LakeRow = {
  agentId: string;
  at: Date;
  /**
   * When the flush wrote the row to the archive (the server's clock, never the agent's): what a saved
   * hunt's "new since the last run" counts on. Not the batch's `received_at`: a batch can wait in the
   * queue, and a run that starts in between cannot see it.
   */
  archivedAt: Date;
  comm: string | null;
  path: string | null;
  imagePath: string | null;
  daddr: string | null;
  query: string | null;
  sha256: string | null;
  event: string;
};

/**
 * `source` is the event's text as received; without it (a queue row written before the text was
 * kept) the event is serialised from the parsed object, which rounds integers above 2^53.
 */
export function lakeRow(agentId: string, event: Record<string, unknown>, receivedAt: Date, source?: string, archivedAt: Date = receivedAt): LakeRow {
  const meta = event.meta;
  const comm = typeof meta === "object" && meta !== null ? (meta as Record<string, unknown>).comm : undefined;
  const sha = typeof event.sha256 === "string" ? event.sha256.toLowerCase() : "";
  return {
    agentId,
    at: eventTime(event, receivedAt),
    archivedAt,
    comm: column(comm),
    path: column(event.path),
    imagePath: column(event.image_path),
    daddr: column(event.daddr),
    query: column(event.query),
    sha256: SHA256.test(sha) ? sha : null,
    event: source ?? JSON.stringify(event),
  };
}

export function encodeParquet(rows: LakeRow[]): Uint8Array {
  const data = (pick: (r: LakeRow) => string | Date | null) => rows.map(pick);
  return new Uint8Array(
    parquetWriteBuffer({
      columnData: [
        { name: "agent_id", data: data((r) => r.agentId), type: "STRING" },
        { name: "ts", data: data((r) => r.at), type: "TIMESTAMP" },
        { name: "archived_at", data: data((r) => r.archivedAt), type: "TIMESTAMP" },
        { name: "comm", data: data((r) => r.comm), type: "STRING" },
        { name: "path", data: data((r) => r.path), type: "STRING" },
        { name: "image_path", data: data((r) => r.imagePath), type: "STRING" },
        { name: "daddr", data: data((r) => r.daddr), type: "STRING" },
        { name: "query", data: data((r) => r.query), type: "STRING" },
        { name: "sha256", data: data((r) => r.sha256), type: "STRING" },
        { name: "event", data: data((r) => r.event), type: "STRING" },
      ],
    })
  );
}

/**
 * Queues one accepted ingest batch. Throws when the insert fails: the caller answers 5xx and the
 * agent retries the segment, so a queue failure delays the lake and loses nothing.
 */
export async function enqueueLakeBatch(
  db: Executor,
  batch: { tenantId: string; agentId: string; events: unknown[]; receivedAt: Date }
): Promise<void> {
  if (batch.events.length === 0) return;
  await db.insert(lakeBatches).values({
    tenantId: batch.tenantId,
    agentId: batch.agentId,
    receivedAt: batch.receivedAt,
    // Strings of source text (see `eventSources`) or, for a caller without it, parsed objects.
    events: batch.events,
    eventCount: batch.events.length,
  });
}

export type DrainResult = {
  batches: number;
  events: number;
  files: number;
  /** Events dropped because their tenant keeps nothing (`lakeRetentionDays` = 0). */
  droppedNoRetention: number;
  /**
   * Events dated at or past their tenant's retention: ingest keeps a past timestamp, and a file in
   * such a day would be deleted at the next retention run, or refill a prefix already recorded as
   * deleted. Dropped here, counted, not written.
   */
  droppedPastRetention: number;
  /** Queued events that were not objects with a string `type`. */
  skippedMalformed: number;
  /** Batches still queued after this drain. */
  remaining: number;
};

type FlushResult = Omit<DrainResult, "remaining">;

function emptyDrain(): DrainResult {
  return { batches: 0, events: 0, files: 0, droppedNoRetention: 0, droppedPastRetention: 0, skippedMalformed: 0, remaining: 0 };
}

function addFlush(total: DrainResult, part: FlushResult): void {
  total.batches += part.batches;
  total.events += part.events;
  total.files += part.files;
  total.droppedNoRetention += part.droppedNoRetention;
  total.droppedPastRetention += part.droppedPastRetention;
  total.skippedMalformed += part.skippedMalformed;
}

/**
 * Drains the queue into files. Two steps, so that a crash cannot make an event land twice (#1093):
 *
 * 1. **Assign.** The oldest unassigned batches get one `flushId`, in a transaction that commits
 *    before any file is written. From then on those batches belong to that flush for good.
 * 2. **Write.** Each assigned flush is written under names built from its `flushId`, then its
 *    batches are deleted, in one transaction. A flush whose write failed or whose process died keeps
 *    its batches and its id, so the next drain writes the same files under the same names with the
 *    same events: the retry replaces, never adds. A batch that arrived meanwhile is assigned to a
 *    different flush, so it cannot change what the failed one holds.
 *
 * Before this, a file's name came from the set of batches the drain happened to pick, so a retry
 * that picked one more batch wrote a differently named file holding the first batch's events again.
 */
export async function drainLakeQueue(
  db: Db,
  store: LakeWriterStore,
  opts: { maxBatches?: number; now?: Date } = {}
): Promise<DrainResult> {
  const now = opts.now ?? new Date();
  await assignNextFlush(db, opts.maxBatches ?? DEFAULT_MAX_BATCHES);

  const total = emptyDrain();
  for (const flushId of await assignedFlushes(db)) {
    const part = await writeFlush({ db, store, flushId, now, clock: () => opts.now ?? new Date() });
    if (part !== null) addFlush(total, part);
  }
  total.remaining = await countQueued(db);
  return total;
}

/** Gives the oldest `max` unassigned batches one new `flushId`, committed before any file is written. */
async function assignNextFlush(db: Db, max: number): Promise<void> {
  await db.transaction(async (tx) => {
    // SKIP LOCKED: two drains at once take different rows instead of waiting on, or repeating, each other.
    const picked = await tx
      .select({ id: lakeBatches.id })
      .from(lakeBatches)
      .where(isNull(lakeBatches.flushId))
      .orderBy(asc(lakeBatches.receivedAt), asc(lakeBatches.id))
      .limit(max)
      .for("update", { skipLocked: true });
    if (picked.length === 0) return;
    await tx
      .update(lakeBatches)
      .set({ flushId: randomUUID() })
      .where(inArray(lakeBatches.id, picked.map((r) => r.id)));
  });
}

/** Every flush that still has batches in the queue: those assigned by this drain and by any earlier one. */
async function assignedFlushes(db: Db): Promise<string[]> {
  const rows = await db.selectDistinct({ flushId: lakeBatches.flushId }).from(lakeBatches).where(isNotNull(lakeBatches.flushId));
  return rows.flatMap((r) => (r.flushId === null ? [] : [r.flushId]));
}

async function countQueued(db: Db): Promise<number> {
  const [row] = await db.select({ batches: count() }).from(lakeBatches);
  return row?.batches ?? 0;
}

/** What the writer needs from a store: `put`, and `list` when it can tell whether a flush left a file behind. */
export type LakeWriterStore = Pick<LakeStore, "put"> & Partial<Pick<LakeStore, "list">>;

function canList(store: LakeWriterStore): store is LakeWriterStore & Pick<LakeStore, "list"> {
  return store.list !== undefined;
}

/** True when the store answers and holds at least one of the keys. Throws when the store cannot list. */
async function anyKeyExists(store: Pick<LakeStore, "list">, keys: string[]): Promise<boolean> {
  for (const key of keys) if ((await store.list(key.slice(0, key.lastIndexOf("/")))).some((f) => f.key === key)) return true;
  return false;
}

/** One flush being written, and the clock its archive stamp is read from. */
type FlushContext = {
  db: Db;
  store: LakeWriterStore;
  flushId: string;
  /** The instant retention is judged against. */
  now: Date;
  clock: () => Date;
};

/** The rows of one file of a flush, and its key. */
type FlushFile = { key: string; rows: LakeRow[] };

/** The archive time a flush's rows are written with, and whether an earlier attempt gave it. */
type ArchiveStamp = { at: Date; fromEarlierAttempt: boolean };

/**
 * The advisory lock class of a flush (#1093): `(FLUSH_LOCK_KEY, hashtext(flushId))`. Before the move
 * to Drizzle the lock was the one-key `hashtext(flushId)`, which `lib/db/locks.ts` does not take.
 */
const FLUSH_LOCK_KEY = 1_093_001;

/** The flush's transaction holds the lock while the files are written; each of its statements is bounded by this. */
const FLUSH_TIME_LIMIT_MS = 120_000;

/** Writes one assigned flush, or returns null when another drain holds it or it is already gone. */
async function writeFlush(context: FlushContext): Promise<FlushResult | null> {
  const { db, store, flushId, now, clock } = context;
  return db.transaction(async (tx) => {
    await limitTransactionTime(tx, FLUSH_TIME_LIMIT_MS);
    // One drain per flush at a time. Two drains writing the same flush would write identical files,
    // but a flush must not be seen half-locked by row locks, so the whole flush is one advisory lock.
    if (!(await tryTransactionLock(tx, FLUSH_LOCK_KEY, flushId))) return null;

    const batches = await tx
      .select()
      .from(lakeBatches)
      .where(eq(lakeBatches.flushId, flushId))
      .orderBy(asc(lakeBatches.receivedAt), asc(lakeBatches.id));
    if (batches.length === 0) return null;
    // The flush's archive time: the one an earlier attempt gave it, else the clock now, under the lock
    // and after the queue read, so it is as late as it can be before the first put. A stamp from an
    // earlier attempt is only kept when that attempt may have left a file (decided below, before any put).
    const stamped = batches.find((b) => b.archivedAt !== null)?.archivedAt ?? null;
    const stamp: ArchiveStamp = { at: stamped ?? clock(), fromEarlierAttempt: stamped !== null };
    const grouping = new FlushGrouping(await retentionOfTenants(tx, batches), stamp.at, now);
    for (const batch of batches) grouping.add(batch);
    const files = grouping.files(flushId);

    await commitArchiveStamp(context, files, stamp);
    // A put that throws may still have written its file (a timeout that lands later is accepted, it can
    // count that flush's events twice); the stamp stays, and the retry decides.
    for (const file of files) await store.put(file.key, encodeParquet(file.rows));

    await tx.delete(lakeBatches).where(inArray(lakeBatches.id, batches.map((b) => b.id)));
    return grouping.result(batches.length);
  });
}

/**
 * Each batch tenant's `lakeRetentionDays`. A tenant that no longer exists cascades its batches away;
 * one that raced the delete has no entry here.
 */
async function retentionOfTenants(tx: Tx, batches: LakeBatch[]): Promise<Map<string, number>> {
  const rows = await tx
    .select({ id: tenants.id, lakeRetentionDays: tenants.lakeRetentionDays })
    .from(tenants)
    .where(inArray(tenants.id, Array.from(new Set(batches.map((b) => b.tenantId)))));
  return new Map(rows.map((t) => [t.id, t.lakeRetentionDays]));
}

/**
 * Decides, before anything is put, the archive stamp a flush's rows carry, and commits it when it is
 * new. A retry decides here whether the earlier attempt's stamp still holds. Some key exists: the
 * stamp is on a file the archive may already have shown a run, keep it (a rewrite under a later stamp
 * would count the events twice). None exists: nothing was ever readable under that stamp, so it is
 * stale (an outage, a crash, a kill before the first put landed) and the flush takes a fresh one. The
 * store cannot list: it is still unhealthy, so the error leaves the flush queued rather than putting
 * under a stamp that cannot be justified. A store without `list` keeps the earlier stamp.
 */
async function commitArchiveStamp({ db, store, flushId, clock }: FlushContext, files: FlushFile[], stamp: ArchiveStamp): Promise<void> {
  if (files.length === 0) return;
  let archivedAt = stamp.at;
  if (stamp.fromEarlierAttempt) {
    if (!canList(store)) return;
    if (await anyKeyExists(store, files.map((f) => f.key))) return;
    archivedAt = clock();
    restamp(files, archivedAt);
  }
  // Committed outside the transaction, so the stamp survives a transaction lost after a put. It runs on
  // its own pool connection while this transaction holds one: a pool of one, or as many concurrent
  // drains as connections, would wait here, without end unless the pool sets a connection timeout.
  await db.update(lakeBatches).set({ archivedAt }).where(eq(lakeBatches.flushId, flushId));
}

function restamp(files: FlushFile[], archivedAt: Date): void {
  for (const file of files) for (const row of file.rows) row.archivedAt = archivedAt;
}

/** A queued event as the lake reads it: its parsed object and, when the queue kept it, its source text. */
type QueuedEvent = { event: Record<string, unknown>; source?: string };

/** A queued element as an event, or null when it is not an object with a string `type`. */
function queuedEvent(queued: unknown): QueuedEvent | null {
  let source: string | undefined;
  let raw: unknown = queued;
  if (typeof queued === "string") {
    source = queued;
    raw = parseOrNull(queued);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw) || typeof (raw as { type?: unknown }).type !== "string") return null;
  return { event: raw as Record<string, unknown>, source };
}

function parseOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The rows of one flush, grouped by (tenant, day, type), and the events it left out and why. Pure:
 * the archive stamp and the instant retention is judged against are given.
 */
class FlushGrouping {
  private readonly groups = new Map<string, { tenantId: string; day: string; type: string; rows: LakeRow[] }>();
  private events = 0;
  private droppedNoRetention = 0;
  private droppedPastRetention = 0;
  private skippedMalformed = 0;

  constructor(
    private readonly retentionOf: Map<string, number>,
    private readonly archivedAt: Date,
    private readonly now: Date
  ) {}

  add(batch: LakeBatch): void {
    const retentionDays = this.retentionOf.get(batch.tenantId);
    if (retentionDays === undefined) return;
    for (const queued of Array.isArray(batch.events) ? batch.events : []) this.addEvent(batch, retentionDays, queued);
  }

  private addEvent(batch: LakeBatch, retentionDays: number, queued: unknown): void {
    const parsed = queuedEvent(queued);
    if (parsed === null) {
      this.skippedMalformed += 1;
      return;
    }
    if (retentionDays === 0) {
      this.droppedNoRetention += 1;
      return;
    }
    const row = lakeRow(batch.agentId, parsed.event, batch.receivedAt, parsed.source, this.archivedAt);
    const day = dayOf(row.at);
    if (isPastRetention(day, retentionDays, this.now)) {
      this.droppedPastRetention += 1;
      return;
    }
    this.groupOf(batch.tenantId, day, typeSegment(parsed.event.type)).rows.push(row);
    this.events += 1;
  }

  private groupOf(tenantId: string, day: string, type: string) {
    const groupKey = `${tenantId}\u0000${day}\u0000${type}`;
    let group = this.groups.get(groupKey);
    if (!group) {
      group = { tenantId, day, type, rows: [] };
      this.groups.set(groupKey, group);
    }
    return group;
  }

  /** The files of the flush, in the order their groups were first met, named after the flush. */
  files(flushId: string): FlushFile[] {
    return Array.from(this.groups.values(), (g) => ({ key: lakeKey(g.tenantId, g.day, g.type, flushId.replace(/-/g, "")), rows: g.rows }));
  }

  result(batches: number): FlushResult {
    const { events, droppedNoRetention, droppedPastRetention, skippedMalformed } = this;
    return { batches, events, files: this.groups.size, droppedNoRetention, droppedPastRetention, skippedMalformed };
  }
}
