import { count, eq, min, sum } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { lakeBatches } from "@/lib/db/schema";

/**
 * The telemetry archive's write queue for one tenant (issue #4): batches the ingest
 * route accepted that `write-lake` has not written yet. The agent's `2xx` means "durably queued",
 * not "in the lake", so the age of the oldest queued batch is the lag a
 * stuck writer or a down object store shows as. Nothing bounds the queue; this makes its growth
 * visible and decides nothing about what to do at a bound.
 */
export type LakeBacklog = {
  batches: number;
  events: number;
  /** Age of the oldest queued batch in ms; `null` when the queue holds none for this tenant. */
  oldestAgeMs: number | null;
};

type Aggregate = { batches: number; events: number | null; oldest: Date | null };

function toBacklog({ batches, events, oldest }: Aggregate, now: Date): LakeBacklog {
  return {
    batches,
    events: events ?? 0,
    // A clock set back can put the oldest batch in the future: never show a negative age.
    oldestAgeMs: oldest ? Math.max(0, now.getTime() - oldest.getTime()) : null,
  };
}

/** What a queue adds up to: the columns of an {@link Aggregate}. */
function queueAggregates() {
  return { batches: count(), events: sum(lakeBatches.eventCount).mapWith(Number), oldest: min(lakeBatches.receivedAt) };
}

export async function loadLakeBacklog(db: Executor, tenantId: string, now: Date): Promise<LakeBacklog> {
  const [aggregate] = await db.select(queueAggregates()).from(lakeBatches).where(eq(lakeBatches.tenantId, tenantId));
  return toBacklog(aggregate ?? { batches: 0, events: null, oldest: null }, now);
}

/** The queue of every tenant that has something queued, in one scan of `lake_batches` (no `tenantId` index to lean on). */
export async function loadLakeBacklogs(db: Executor, now: Date): Promise<Array<{ tenantId: string } & LakeBacklog>> {
  const rows = await db
    .select({ tenantId: lakeBatches.tenantId, ...queueAggregates() })
    .from(lakeBatches)
    .groupBy(lakeBatches.tenantId);
  return rows.map(({ tenantId, ...aggregate }) => ({ tenantId, ...toBacklog(aggregate, now) }));
}
