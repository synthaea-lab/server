import { createHash, randomUUID } from "node:crypto";
import { parquetMetadata, parquetReadObjects } from "hyparquet";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { tryTransactionLock } from "@/lib/db/locks";
import { lakeBatches, lakeCompactions, tenants } from "@/lib/db/schema";
import { arrayBufferOf } from "@/lib/lake/bytes";
import type { LakeReader, LakeStore } from "@/lib/lake/store";
import { dayOf, encodeParquet, isPastRetention, type LakeRow } from "@/lib/lake/writer";

/**
 * Compaction of the telemetry lake (issue #4). The writer puts one small file
 * per (tenant, day, type) per flush; this merges the small files of a closed day into one.
 *
 * Which partitions: a day strictly before today (UTC), of a tenant that keeps events, and not one the
 * retention job could delete within a day (a merge there would race the deletion and could refill a
 * prefix recorded as deleted). A "closed" day is not final: an event with a past timestamp still inside
 * retention adds a small file to it later, and the next run merges that file with the compacted one.
 *
 * Crash safety. The merged file and the deletion of its inputs are two store calls, so a crash between
 * them would leave every row twice. A `LakeCompaction` row is written first, with the output key and the
 * input keys; the next run finishes a row whose output is in the store (deletes the inputs still there)
 * and abandons one whose output never landed (nothing was deleted). The merged key is a hash of its
 * inputs, so a retried merge of the same files rewrites the same file. A reader that lists the partition
 * between the write and the deletes sees the rows twice, for as long as that takes.
 *
 * A file whose flush still has batches in the queue is not an input: the writer deletes the batches only
 * after its puts, so a crashed drain that is retried writes the same names again and replaces them, and
 * a merged copy of those rows would stay beside the rewritten files for good (#1093).
 *
 * One compaction per partition at a time: a transaction-scoped advisory lock, held while the files move.
 * The work does not run on its transaction, so the merge stops writing past {@link LOCK_BUDGET_MS}. A reader that lists a partition and then meets a deleted input
 * lists it again and reads the merged file instead (lib/lake/query.ts).
 * Everything is read into memory, so a run takes at most {@link MAX_INPUT_BYTES} of input per partition;
 * what is left waits for the next run.
 */

/** A file under this size is a candidate: a flush's file. Merged files are larger once a day holds enough events. */
export const SMALL_FILE_BYTES = 8 * 1024 * 1024;
/** A partition is compacted once it holds at least this many candidates. */
export const MIN_FILES = 8;
/** The most input read for one merge. */
export const MAX_INPUT_BYTES = 128 * 1024 * 1024;
/** Partitions merged by one run, so that a run stays short; the rest wait. */
export const MAX_PARTITIONS = 50;

const PARTITION_KEY = /^tenant=([A-Za-z0-9_-]+)\/date=(\d{4}-\d{2}-\d{2})\/type=([a-z][a-z0-9_]{0,63})\/[A-Za-z0-9_.-]+\.parquet$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export type CompactionResult = {
  runId: string;
  partitionsCompacted: number;
  filesMerged: number;
  bytesBefore: number;
  bytesAfter: number;
  /** Rows of an earlier, interrupted merge that this run finished (inputs deleted). */
  finished: number;
  /** Rows of an earlier merge whose output never landed: given up, nothing had been deleted. */
  abandoned: number;
  failedPartitions: number;
  errors: string[];
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const MAX_ERRORS = 5;

type Listed = { key: string; size: number };

/** The merged file's key: the hash of its sorted input keys, so a retried merge writes the same file. */
export function compactedKey(tenantId: string, day: string, type: string, inputKeys: string[]): string {
  const hash = createHash("sha256").update([...inputKeys].sort().join("\n")).digest("hex").slice(0, 32);
  return `tenant=${tenantId}/date=${day}/type=${type}/c-${hash}.parquet`;
}

function toRow(r: Record<string, unknown>): LakeRow {
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  const at = r.ts instanceof Date ? r.ts : new Date(Number(r.ts));
  return {
    agentId: String(r.agent_id ?? ""),
    at,
    // A file written before the column existed has none: the best it can say is the event's own stamp.
    archivedAt: r.archived_at instanceof Date ? r.archived_at : at,
    comm: text(r.comm),
    path: text(r.path),
    imagePath: text(r.image_path),
    daddr: text(r.daddr),
    query: text(r.query),
    sha256: text(r.sha256),
    event: String(r.event ?? ""),
  };
}

async function readRows(reader: LakeReader, key: string): Promise<LakeRow[]> {
  const file = arrayBufferOf(await reader.get(key));
  return ((await parquetReadObjects({ file })) as Record<string, unknown>[]).map(toRow);
}

/** Whether the compactor may touch this day: closed, and not about to be pruned. */
export function isCompactable(day: string, retentionDays: number, now: Date): boolean {
  if (retentionDays <= 0) return false;
  if (day >= dayOf(now)) return false;
  return !isPastRetention(day, retentionDays, new Date(now.getTime() + DAY_MS));
}

export type CompactionOptions = { minFiles?: number; smallBytes?: number; maxInputBytes?: number; maxPartitions?: number; lockBudgetMs?: number };

type CompactionLimits = Required<CompactionOptions>;

function compactionLimits(opts: CompactionOptions): CompactionLimits {
  return {
    minFiles: opts.minFiles ?? MIN_FILES,
    smallBytes: opts.smallBytes ?? SMALL_FILE_BYTES,
    maxInputBytes: opts.maxInputBytes ?? MAX_INPUT_BYTES,
    maxPartitions: opts.maxPartitions ?? MAX_PARTITIONS,
    lockBudgetMs: opts.lockBudgetMs ?? LOCK_BUDGET_MS,
  };
}

/** One run's totals and its failures. */
class CompactionRun {
  readonly result: CompactionResult;

  constructor(runId: string) {
    this.result = {
      runId,
      partitionsCompacted: 0,
      filesMerged: 0,
      bytesBefore: 0,
      bytesAfter: 0,
      finished: 0,
      abandoned: 0,
      failedPartitions: 0,
      errors: [],
    };
  }

  fail(where: string, e: unknown): void {
    this.result.failedPartitions += 1;
    if (this.result.errors.length < MAX_ERRORS) this.result.errors.push(`${where}: ${message(e)}`);
    console.error(`Lake compaction: ${where}:`, e);
  }

  countSettled(how: "compacted" | "abandoned"): void {
    if (how === "compacted") this.result.finished += 1;
    else this.result.abandoned += 1;
  }

  countMerge(inputs: Listed[], bytesBefore: number, bytesAfter: number): void {
    this.result.partitionsCompacted += 1;
    this.result.filesMerged += inputs.length;
    this.result.bytesBefore += bytesBefore;
    this.result.bytesAfter += bytesAfter;
  }
}

/** One compaction run: where it records and moves files, its limits, its totals, and the instant days are judged at. */
type CompactionContext = {
  db: Db;
  store: LakeStore;
  reader: LakeReader;
  now: Date;
  limits: CompactionLimits;
  run: CompactionRun;
};

/** A (tenant, day, type) partition and the files a listing found in it. */
type PartitionFiles = { tenantId: string; day: string; type: string; files: Listed[] };

function partitionPath(p: { tenantId: string; day: string; type: string }): string {
  return `tenant=${p.tenantId}/date=${p.day}/type=${p.type}`;
}

export async function compactLake(
  db: Db,
  io: { store: LakeStore; reader: LakeReader },
  now: Date = new Date(),
  opts: CompactionOptions = {}
): Promise<CompactionResult> {
  const context: CompactionContext = { db, store: io.store, reader: io.reader, now, limits: compactionLimits(opts), run: new CompactionRun(randomUUID()) };
  const tenantRows = await db.select({ id: tenants.id, lakeRetentionDays: tenants.lakeRetentionDays }).from(tenants);
  // Interrupted merges first, wherever they are: they hold files that a reader sees twice.
  const pending = await db.select().from(lakeCompactions).where(isNull(lakeCompactions.completedAt)).orderBy(asc(lakeCompactions.startedAt));
  const retention = new Map(tenantRows.map((t) => [t.id, t.lakeRetentionDays]));

  for (const row of pending) await finishInterrupted(context, row);
  for (const tenant of tenantRows) {
    if (isRunFull(context)) break;
    await compactTenant(context, tenant.id, retention.get(tenant.id) ?? 0);
  }
  return context.run.result;
}

function isRunFull({ run, limits }: CompactionContext): boolean {
  return run.result.partitionsCompacted >= limits.maxPartitions;
}

/** Settles a merge an earlier run left open, under its partition's lock. */
async function finishInterrupted(context: CompactionContext, row: SettledRow): Promise<void> {
  const { db, store, run, limits } = context;
  const where = `tenant=${row.tenantId}/date=${row.date}/type=${row.type}`;
  try {
    await withPartitionLock(db, where, async (lock) => run.countSettled(await settle(db, store, row, lock)), limits.lockBudgetMs);
  } catch (e) {
    run.fail(where, e);
  }
}

/** Merges the candidate partitions of one tenant, until the run has merged as many as it may. */
async function compactTenant(context: CompactionContext, tenantId: string, retentionDays: number): Promise<void> {
  const { db, store, now, limits, run } = context;
  let listed: Listed[];
  try {
    listed = await store.list(`tenant=${tenantId}/`);
  } catch (e) {
    run.fail(`tenant=${tenantId}`, e);
    return;
  }
  for (const partition of partitionsOf(listed, tenantId)) {
    if (isRunFull(context)) break;
    if (!isCompactable(partition.day, retentionDays, now)) continue;
    if (partition.files.filter((f) => f.size < limits.smallBytes).length < limits.minFiles) continue;
    const where = partitionPath(partition);
    try {
      await withPartitionLock(db, where, (lock) => compactPartition(context, partition, lock), limits.lockBudgetMs);
    } catch (e) {
      run.fail(where, e);
    }
  }
}

/** A tenant's listing by (day, type) partition, in the order the listing first met each. */
function partitionsOf(listed: Listed[], tenantId: string): PartitionFiles[] {
  const partitions = new Map<string, PartitionFiles>();
  for (const f of listed) {
    const m = PARTITION_KEY.exec(f.key);
    if (!m || m[1] !== tenantId) continue;
    const partitionKey = `${m[2]}/${m[3]}`;
    const p = partitions.get(partitionKey) ?? { tenantId, day: m[2], type: m[3], files: [] };
    p.files.push(f);
    partitions.set(partitionKey, p);
  }
  return Array.from(partitions.values());
}

/** Under the partition's lock: checks again what the first listing decided, then merges. */
async function compactPartition(context: CompactionContext, partition: PartitionFiles, lock: PartitionLock): Promise<void> {
  const { db, store, now, limits, run } = context;
  // The retention read at the start of the run may be stale: a tenant whose retention was lowered
  // meanwhile could have this day recorded as deleted, and a merge would refill the prefix.
  const [current] = await db.select({ lakeRetentionDays: tenants.lakeRetentionDays }).from(tenants).where(eq(tenants.id, partition.tenantId));
  if (current === undefined || !isCompactable(partition.day, current.lakeRetentionDays, now)) return;
  // Re-listed under the lock: another run may have merged this partition since the first listing.
  const fresh = (await store.list(`${partitionPath(partition)}/`)).filter((f) => PARTITION_KEY.test(f.key));
  // A file whose flush still has batches is not final: the writer deletes the batches only after its
  // puts, so a crashed drain that is retried writes the same names again and replaces them. Merged
  // away, those rows would be in the merged file and in the rewritten ones for good.
  const open = await openFlushes(db, partition.tenantId);
  const small = fresh.filter((f) => f.size < limits.smallBytes && !open.has(flushOf(f.key)));
  if (small.length < limits.minFiles) return;
  const { inputs, total } = takeInputs(small, limits.maxInputBytes);
  const out = await mergePartition(context, partition, inputs, lock);
  run.countMerge(inputs, total, out);
}

/** The first files that fit in `maxInputBytes`, and their total size; always at least one. */
function takeInputs(small: Listed[], maxInputBytes: number): { inputs: Listed[]; total: number } {
  let total = 0;
  const inputs: Listed[] = [];
  for (const f of small) {
    if (inputs.length > 0 && total + f.size > maxInputBytes) break;
    inputs.push(f);
    total += f.size;
  }
  return { inputs, total };
}

/**
 * The time a merge may hold the lock before it stops writing. The work runs on `db`, not on the
 * lock's transaction, so no limit on that transaction would stop it, and the transaction stays open,
 * the lock held, until the work returns. The merge calls {@link PartitionLock.assertHeld} before each
 * of its writes (the intent row, the merged file, the deletes) and gives up past this budget. (On
 * Prisma the transaction was rolled back after 300 s, releasing the lock while a write could still
 * run; the budget kept the margin for it.)
 */
export const LOCK_BUDGET_MS = 240_000;

/**
 * The lock's class key: `hashtext('lake-compaction')`, what the lock was taken with before the move
 * to Drizzle (`lib/db/locks.ts` takes the class as a number), so the lock is the same one. A second
 * key, the partition, keeps it apart from another feature's one-key `hashtext` lock.
 */
const COMPACTION_LOCK_KEY = -725_419_295;

type PartitionLock = { assertHeld: () => void };

/** One compaction per partition at a time; the lock is released when the transaction ends. */
async function withPartitionLock(db: Db, where: string, work: (lock: PartitionLock) => Promise<void>, budgetMs = LOCK_BUDGET_MS): Promise<void> {
  await db.transaction(async (tx) => {
    if (!(await tryTransactionLock(tx, COMPACTION_LOCK_KEY, where))) return;
    const started = Date.now();
    await work({
      assertHeld: () => {
        if (Date.now() - started > budgetMs) throw new Error(`the partition lock has been held for more than ${budgetMs} ms: stopping before it can expire`);
      },
    });
  });
}

/** The name of a flush file without `.parquet`: the `flushId` with its dashes removed (lib/lake/writer.ts), or `c-<hash>` for a merged file. */
function flushOf(key: string): string {
  return key.slice(key.lastIndexOf("/") + 1).replace(/\.parquet$/, "");
}

/** The flushes (dashless `flushId`s) that still have a batch in the queue: their files may be rewritten by a retry. */
async function openFlushes(db: Db, tenantId: string): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ flushId: lakeBatches.flushId })
    .from(lakeBatches)
    .where(and(eq(lakeBatches.tenantId, tenantId), isNotNull(lakeBatches.flushId)));
  return new Set(rows.flatMap((r) => (r.flushId === null ? [] : [r.flushId.replace(/-/g, "")])));
}

/** Merges `inputs` into one file of the partition; returns the merged file's size. */
async function mergePartition(context: CompactionContext, partition: PartitionFiles, inputs: Listed[], lock: PartitionLock): Promise<number> {
  const { db, store, reader, now, run } = context;
  const rows: LakeRow[] = [];
  for (const f of inputs) rows.push(...(await readRows(reader, f.key)));
  // Oldest first, then input order (a stable sort): what a reader gets from the files one after the other.
  rows.sort((a, b) => a.at.getTime() - b.at.getTime());
  const bytes = encodeParquet(rows);
  const encoded = Number(parquetMetadata(arrayBufferOf(bytes)).num_rows);
  if (encoded !== rows.length) throw new Error(`merged file holds ${encoded} rows, expected ${rows.length}: nothing deleted`);

  const inputKeys = inputs.map((f) => f.key);
  const { tenantId, day, type } = partition;
  const outputKey = compactedKey(tenantId, day, type, inputKeys);
  lock.assertHeld();
  // Intent first. If this cannot be written nothing has moved.
  const [record] = await db
    .insert(lakeCompactions)
    .values({
      tenantId,
      date: day,
      type,
      runId: run.result.runId,
      outputKey,
      inputKeys,
      rowCount: rows.length,
      bytesIn: BigInt(inputs.reduce((n, f) => n + f.size, 0)),
      bytesOut: BigInt(bytes.byteLength),
      startedAt: now,
    })
    .returning();
  lock.assertHeld();
  await store.put(outputKey, bytes);
  await settle(db, store, record, lock);
  return bytes.byteLength;
}

/** A compaction row as {@link settle} reads it. */
type SettledRow = { id: string; tenantId: string; date: string; type: string; outputKey: string; inputKeys: unknown; bytesOut: bigint };

/**
 * Finishes a compaction row. If its output is in the store at the size it was written, the inputs
 * still there are deleted and the row is "compacted"; if not, the merge is given up ("abandoned") and
 * no input is touched. Throws when the store fails: the row stays open for the next run.
 */
async function settle(
  db: Db,
  store: LakeStore,
  row: SettledRow,
  lock: PartitionLock
): Promise<"compacted" | "abandoned"> {
  const where = `tenant=${row.tenantId}/date=${row.date}/type=${row.type}`;
  const listed = await store.list(`${where}/`);
  const present = new Map(listed.map((f) => [f.key, f.size]));
  const inputKeys = (Array.isArray(row.inputKeys) ? row.inputKeys : []).filter((k): k is string => typeof k === "string");

  if (present.get(row.outputKey) !== Number(row.bytesOut)) {
    // A merged file that is there at another size is not final, and its name belongs to the compactor:
    // left in place its rows would be read twice for good, and under 8 MiB the next run would take it as an input.
    if (present.has(row.outputKey)) await store.delete([row.outputKey]);
    await recordSettlement(db, row.id, { completedAt: new Date(), finishedHow: "abandoned", deletedCount: 0, error: "the merged file is not in the store" });
    return "abandoned";
  }
  // Never the output itself, even if a key list were wrong.
  const toDelete = inputKeys.filter((k) => k !== row.outputKey && present.has(k));
  lock.assertHeld();
  const res = await store.delete(toDelete);
  if (res.failed.length > 0) {
    await recordSettlement(db, row.id, { deletedCount: res.deleted.length, error: `${res.failed[0].key}: ${res.failed[0].error}` });
    throw new Error(`could not delete ${res.failed.length} merged input(s): ${res.failed[0].key}: ${res.failed[0].error}`);
  }
  await recordSettlement(db, row.id, { completedAt: new Date(), finishedHow: "compacted", deletedCount: res.deleted.length, error: null });
  return "compacted";
}

type Settlement = Partial<Pick<typeof lakeCompactions.$inferInsert, "completedAt" | "finishedHow" | "deletedCount" | "error">>;

async function recordSettlement(db: Db, id: string, settlement: Settlement): Promise<void> {
  await db.update(lakeCompactions).set(settlement).where(eq(lakeCompactions.id, id));
}
