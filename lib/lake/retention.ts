import { createHash, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { lakeDeletions, tenants } from "@/lib/db/schema";
import type { LakeStore } from "@/lib/lake/store";
import { isPastRetention } from "@/lib/lake/writer";

/**
 * The telemetry lake's retention job (issue #77, the lake design section 5). A tenant's retention is
 * `tenants.lake_retention_days`; a `date=` partition whose age in days (UTC, against `now`) has
 * reached it is deleted whole, and each deletion writes a `LakeDeletion` row: the tenant, the date,
 * how many files and bytes and a hash of the listing, then what really went, what did not, and
 * whether every file of that listing is gone afterwards (a file the writer added meanwhile is
 * recorded as `arrivedDuringDeletion` and left for the next run: it is not a failed deletion). "Provable" means that row; it does not reach the
 * storage provider's own backups or versioning.
 *
 * The row is written BEFORE the deletion and completed after it, so that a deletion which half
 * happens (a later batch fails, the process dies, the database goes away) leaves a record of what
 * it set out to remove, and a row with no `completedAt` says it never finished. One partition's
 * failure is recorded and the run goes on to the next: it does not stop the other tenants'.
 *
 * A retention of 0 keeps nothing, today's partition included. Lowering a tenant's retention deletes
 * at the next run; raising it does not bring anything back.
 *
 * Not deleted, on purpose: a `tenant=` prefix whose tenant no longer exists in Postgres. Deleting
 * on a guess about which tenant ids are real is how a bad lookup becomes data loss, so they are
 * counted and left for a person.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const TENANT_DIR = /^tenant=([A-Za-z0-9_-]+)\//;
const DATE_DIR = /^tenant=[A-Za-z0-9_-]+\/date=(\d{4}-\d{2}-\d{2})\//;

/** Whole days from the UTC date `YYYY-MM-DD` to the UTC day of `now`; negative for a date in the future. */
export function ageInDays(date: string, now: Date): number {
  const day = Date.parse(`${date}T00:00:00.000Z`);
  if (Number.isNaN(day)) return Number.NaN;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((today - day) / DAY_MS);
}

/** A partition is deleted once it is `retentionDays` old; an unparseable date is never deleted. */
export function isExpired(date: string, retentionDays: number, now: Date): boolean {
  // One definition, shared with the writer: what it refuses to write, this job deletes.
  return isPastRetention(date, retentionDays, now);
}

export function manifestHash(files: { key: string; size: number }[]): string {
  const lines = files
    .map((f) => `${f.key}:${f.size}`)
    .sort()
    .join("\n");
  return createHash("sha256").update(lines).digest("hex");
}

export type RetentionResult = {
  runId: string;
  partitionsDeleted: number;
  filesDeleted: number;
  bytesDeleted: number;
  /** Partitions whose prefix did not list empty after the deletion (or could not be listed): the audit row says so and the job answers an error. */
  notEmpty: number;
  /** Partitions whose deletion hit an error or could not be recorded; the others in the run were still done. */
  failedPartitions: number;
  /** The first few error messages, for the log and the response. */
  errors: string[];
  /** `tenant=` prefixes with no tenant in Postgres, left untouched. */
  orphanTenantPrefixes: number;
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const MAX_ERRORS = 5;

type Listed = { key: string; size: number };

/** One `date=` partition of one tenant, as the run's listing found it. */
type Partition = { tenantId: string; date: string; files: Listed[] };

export async function pruneLake(db: Executor, store: LakeStore, now: Date = new Date()): Promise<RetentionResult> {
  const run = new RetentionRun(randomUUID());
  // Before listing, and so before anything is written or deleted: a store that cannot prove a deletion deletes nothing.
  await store.assertDeletable?.();
  const byTenant = partitionsByTenant(await store.list(""));
  const retention = await retentionOf(db, Array.from(byTenant.keys()));

  for (const [tenantId, dates] of Array.from(byTenant)) {
    const days = retention.get(tenantId);
    if (days === undefined) {
      run.result.orphanTenantPrefixes += 1;
      continue;
    }
    for (const [date, files] of Array.from(dates)) {
      if (isExpired(date, days, now)) await deletePartition({ db, store, run, now }, { tenantId, date, files });
    }
  }
  return run.result;
}

/** The lake's files by tenant, then by date; a key that is not a lake partition is not ours to delete. */
function partitionsByTenant(all: Listed[]): Map<string, Map<string, Listed[]>> {
  const byTenant = new Map<string, Map<string, Listed[]>>();
  for (const file of all) {
    const t = TENANT_DIR.exec(file.key);
    const d = DATE_DIR.exec(file.key);
    if (!t || !d) continue;
    const dates = byTenant.get(t[1]) ?? new Map<string, Listed[]>();
    const list = dates.get(d[1]) ?? [];
    list.push(file);
    dates.set(d[1], list);
    byTenant.set(t[1], dates);
  }
  return byTenant;
}

async function retentionOf(db: Executor, tenantIds: string[]): Promise<Map<string, number>> {
  const rows = await db.select({ id: tenants.id, lakeRetentionDays: tenants.lakeRetentionDays }).from(tenants).where(inArray(tenants.id, tenantIds));
  return new Map(rows.map((t) => [t.id, t.lakeRetentionDays]));
}

/** One run's totals, and its failures, each partition counted once however many things went wrong with it. */
class RetentionRun {
  readonly result: RetentionResult;
  private readonly failed = new Set<string>();

  constructor(readonly runId: string) {
    this.result = {
      runId,
      partitionsDeleted: 0,
      filesDeleted: 0,
      bytesDeleted: 0,
      notEmpty: 0,
      failedPartitions: 0,
      errors: [],
      orphanTenantPrefixes: 0,
    };
  }

  fail(where: string, what: string, e: unknown): void {
    this.failed.add(where);
    this.result.failedPartitions = this.failed.size;
    if (this.result.errors.length < MAX_ERRORS) this.result.errors.push(`${where}: ${what}: ${message(e)}`);
    console.error(`Lake retention: ${where}: ${what}:`, e);
  }

  count(where: string, outcome: DeletionOutcome): void {
    if (outcome.deletedCount !== null && outcome.deletedCount > 0) {
      this.result.partitionsDeleted += 1;
      this.result.filesDeleted += outcome.deletedCount;
      this.result.bytesDeleted += outcome.bytesDeleted;
    }
    if (!outcome.verifiedEmpty) {
      this.result.notEmpty += 1;
      if (outcome.error !== null) this.fail(where, "not fully deleted", outcome.error);
    }
  }
}

/** One retention run: where it records, what it deletes from, its totals, and the instant ages are judged at. */
type PruneContext = { db: Executor; store: LakeStore; run: RetentionRun; now: Date };

async function deletePartition({ db, store, run, now }: PruneContext, partition: Partition): Promise<void> {
  const where = `tenant=${partition.tenantId}/date=${partition.date}`;
  // Intent first. If this cannot be written nothing has been deleted, and the partition waits for the next run.
  let rowId: string;
  try {
    rowId = await recordIntent(db, run.runId, now, partition);
  } catch (e) {
    run.fail(where, "not deleted, the audit row could not be written", e);
    return;
  }
  const attempt = await deleteFromStore(store, partition.files);
  const remaining = await listRemaining(store, where, partition.files);
  const outcome = deletionOutcome(where, partition.files, attempt, remaining);
  try {
    await db
      .update(lakeDeletions)
      .set({
        completedAt: new Date(),
        deletedCount: outcome.deletedCount,
        failedCount: outcome.failedCount,
        arrivedDuringDeletion: outcome.arrived,
        error: outcome.error,
        verifiedEmpty: outcome.verifiedEmpty,
      })
      .where(eq(lakeDeletions.id, rowId));
  } catch (e) {
    run.fail(where, "deleted, but the audit row could not be completed", e);
  }
  run.count(where, outcome);
}

/** Writes the deletion's audit row before anything is deleted; returns its id. */
async function recordIntent(db: Executor, runId: string, now: Date, { tenantId, date, files }: Partition): Promise<string> {
  const bytes = files.reduce((n, f) => n + f.size, 0);
  const [row] = await db
    .insert(lakeDeletions)
    .values({ tenantId, date, objectCount: files.length, bytes: BigInt(bytes), manifestSha256: manifestHash(files), runId, deletedAt: now })
    .returning({ id: lakeDeletions.id });
  return row.id;
}

/** What the store said about a deletion: the keys it removed (null when it threw), how many it reported failed, the first error. */
type StoreDeletion = { deletedKeys: string[] | null; failedCount: number; firstError: string | null };

async function deleteFromStore(store: LakeStore, files: Listed[]): Promise<StoreDeletion> {
  try {
    const res = await store.delete(files.map((f) => f.key));
    const firstError = res.failed.length > 0 ? `${res.failed[0].key}: ${res.failed[0].error}` : null;
    return { deletedKeys: res.deleted, failedCount: res.failed.length, firstError };
  } catch (e) {
    return { deletedKeys: null, failedCount: 0, firstError: message(e) };
  }
}

/**
 * What is under the partition's prefix after the deletion: the listed files still there and the
 * files that arrived meanwhile; or why it could not be listed.
 */
type RemainingListing = { ok: true; left: Set<string>; arrived: number } | { ok: false; error: string };

async function listRemaining(store: LakeStore, where: string, files: Listed[]): Promise<RemainingListing> {
  // Only the keys of the listing the deletion started from count: a file written under the prefix
  // since (an old-dated event flushed meanwhile) is not ours to have deleted, nor a failure.
  const manifest = new Set(files.map((f) => f.key));
  try {
    const listed = await store.list(`${where}/`);
    const left = new Set(listed.filter((f) => manifest.has(f.key)).map((f) => f.key));
    return { ok: true, left, arrived: listed.length - left.size };
  } catch (e) {
    return { ok: false, error: message(e) };
  }
}

/** What the audit row and the run's totals say about one partition's deletion. */
type DeletionOutcome = {
  deletedCount: number | null;
  failedCount: number | null;
  arrived: number | null;
  error: string | null;
  verifiedEmpty: boolean;
  bytesDeleted: number;
};

/**
 * What is really left decides, not what the store said: a delete that threw may have removed some.
 * When the listing failed afterwards, the store's own report is all there is.
 */
function deletionOutcome(where: string, files: Listed[], attempt: StoreDeletion, remaining: RemainingListing): DeletionOutcome {
  const sizeOf = (kept: (f: Listed) => boolean) => files.filter(kept).reduce((n, f) => n + f.size, 0);
  if (!remaining.ok) {
    const deletedKeys = attempt.deletedKeys ?? [];
    return {
      deletedCount: attempt.deletedKeys === null ? null : attempt.deletedKeys.length,
      failedCount: attempt.failedCount > 0 ? attempt.failedCount : null,
      arrived: null,
      error: attempt.firstError ?? `could not list ${where}/ after the deletion: ${remaining.error}`,
      verifiedEmpty: false,
      bytesDeleted: sizeOf((f) => deletedKeys.includes(f.key)),
    };
  }
  const left = remaining.left.size;
  return {
    deletedCount: files.length - left,
    failedCount: left,
    arrived: remaining.arrived,
    error: attempt.firstError,
    verifiedEmpty: left === 0,
    // The sizes of the keys that went, not the planned total: a partial deletion adds only what it removed.
    bytesDeleted: sizeOf((f) => !remaining.left.has(f.key)),
  };
}
