import { eq, gte, lt, max, sql, sum, type AnyColumn, type SQL } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { ingestStats } from "@/lib/db/schema";
import { excluded } from "@/lib/db/upsert";

/**
 * Ingest health (issue #899): what the server accepted, refused and skipped per agent, per kind
 * of data and per hour, and how late it was. Written best effort by the ingest routes; read by
 * `/console/hosts?view=ingest`. The definition is the one proposed in #899 and awaits the owner's confirmation.
 *
 * Only a request that identified an enrolled agent is counted: a refusal before that (bad proxy
 * secret, no certificate, unknown agent) has no agent to attribute it to.
 */
export const INGEST_KINDS = ["events", "detection", "beacon"] as const;
export type IngestKind = (typeof INGEST_KINDS)[number];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** How long hourly rows are kept (the dashboard reads the last hour; the rest is for diagnosis). */
export const DEFAULT_INGEST_STATS_RETENTION_DAYS = 14;

/** What one request contributes to its hour bucket. */
export type IngestOutcome = {
  received: number;
  accepted: number;
  /** Entries of an accepted batch dropped as malformed. */
  skipped: number;
  /** HTTP status when the whole request was refused; `null` when it was accepted. */
  refusedStatus: number | null;
  /** Ingest time minus event time over the batch; `null` when it carries no event time. */
  lag: Lag | null;
};

/** Sum, count and worst of ingest time minus event time, ms: a row cannot hold a median, it holds these. */
export type Lag = { sumMs: number; count: number; maxMs: number };

/** The start of the hour `at` falls in. */
export function hourBucket(at: Date): Date {
  return new Date(Math.floor(at.getTime() / HOUR_MS) * HOUR_MS);
}

/** An accepted request of `received` entries, `skipped` of which were dropped. */
export function acceptedOutcome(received: number, skipped: number, lag: Lag | null): IngestOutcome {
  return { received, accepted: received - skipped, skipped, refusedStatus: null, lag };
}

/** A request refused with `status`; its entries (`received`, 0 if unread) were not taken. */
export function refusedOutcome(status: number, received = 0): IngestOutcome {
  return { received, accepted: 0, skipped: 0, refusedStatus: status, lag: null };
}

/**
 * Ingest time minus event time over a batch. Never negative: an event stamped in the future
 * (inside the clock-skew allowance) is on time, not early. `null` for an empty list.
 */
export function lagOf(eventTimes: Date[], now: Date): Lag | null {
  if (eventTimes.length === 0) return null;
  const lag: Lag = { sumMs: 0, count: eventTimes.length, maxMs: 0 };
  for (const at of eventTimes) {
    const ms = Math.max(0, now.getTime() - at.getTime());
    lag.sumMs += ms;
    lag.maxMs = Math.max(lag.maxMs, ms);
  }
  return lag;
}

/**
 * Adds `outcome` to the agent's bucket for `kind`. Never throws: a stats failure must not fail an
 * ingest or make the agent retry a batch the server already took.
 */
export async function recordIngest(
  db: Executor,
  tenantId: string,
  agentId: string,
  kind: IngestKind,
  outcome: IngestOutcome,
  now: Date
): Promise<void> {
  try {
    await db
      .insert(ingestStats)
      .values({ tenantId, agentId, kind, bucket: hourBucket(now), ...bucketCounts(outcome, now) })
      .onConflictDoUpdate({
        target: [ingestStats.tenantId, ingestStats.agentId, ingestStats.kind, ingestStats.bucket],
        set: {
          received: addedUp(ingestStats.received),
          accepted: addedUp(ingestStats.accepted),
          skipped: addedUp(ingestStats.skipped),
          refused4Xx: addedUp(ingestStats.refused4Xx),
          refused5Xx: addedUp(ingestStats.refused5Xx),
          lagSumMs: addedUp(ingestStats.lagSumMs),
          lagCount: addedUp(ingestStats.lagCount),
          lagMaxMs: greatestOf(ingestStats.lagMaxMs),
          lastAcceptedAt: greatestOf(ingestStats.lastAcceptedAt),
        },
      });
  } catch (error) {
    console.error("Ingest stats update failed:", error);
  }
}

/** What one request adds to its bucket's counters. */
function bucketCounts(outcome: IngestOutcome, now: Date) {
  const refused = outcome.refusedStatus;
  return {
    received: outcome.received,
    accepted: outcome.accepted,
    skipped: outcome.skipped,
    refused4Xx: refused !== null && refused < 500 ? 1 : 0,
    refused5Xx: refused !== null && refused >= 500 ? 1 : 0,
    lagSumMs: BigInt(outcome.lag?.sumMs ?? 0),
    lagCount: outcome.lag?.count ?? 0,
    lagMaxMs: outcome.lag ? BigInt(outcome.lag.maxMs) : null,
    lastAcceptedAt: refused === null ? now : null,
  };
}

/** The stored counter plus the one the conflicting insert proposed. */
function addedUp(column: AnyColumn): SQL {
  return sql`${column} + ${excluded(column)}`;
}

/** The later or larger of the stored value and the proposed one; `greatest` skips a null. */
function greatestOf(column: AnyColumn): SQL {
  return sql`greatest(${column}, ${excluded(column)})`;
}

/** One agent's ingest health: per kind, when data last got in, and what was refused or late. */
export type AgentIngestHealth = {
  agentId: string;
  /** ISO time of the last accepted request per kind; `null` when none is retained. */
  lastAccepted: Record<IngestKind, string | null>;
  /** Over the window: whole requests refused (4xx / 5xx), and entries skipped as malformed. */
  refused4xx: number;
  refused5xx: number;
  skipped: number;
  /** Event lag over the window, ms: mean and worst; `null` when nothing with an event time came in. */
  lagMeanMs: number | null;
  lagMaxMs: number | null;
};

/** The dashboard window: the hour buckets from the one `now - 1 h` falls in (so 1 to 2 hours of data). */
export function windowStart(now: Date): Date {
  return hourBucket(new Date(now.getTime() - HOUR_MS));
}

type Row = {
  agent_id: string;
  kind: string;
  last_accepted_at: Date | null;
  refused_4xx: number | null;
  refused_5xx: number | null;
  skipped: number | null;
  lag_sum_ms: number | null;
  lag_count: number | null;
  lag_max_ms: number | null;
};

/** Ingest health of every agent of the tenant that has any retained row. */
export async function loadIngestHealth(db: Executor, tenantId: string, now: Date): Promise<Map<string, AgentIngestHealth>> {
  const since = windowStart(now);
  const inWindow = (aggregate: SQL) => sql`${aggregate} filter (where ${gte(ingestStats.bucket, since)})`;
  const rows = await db
    .select({
      agent_id: ingestStats.agentId,
      kind: ingestStats.kind,
      last_accepted_at: max(ingestStats.lastAcceptedAt),
      refused_4xx: asInteger(inWindow(sum(ingestStats.refused4Xx))),
      refused_5xx: asInteger(inWindow(sum(ingestStats.refused5Xx))),
      skipped: asInteger(inWindow(sum(ingestStats.skipped))),
      lag_sum_ms: asDouble(inWindow(sum(ingestStats.lagSumMs))),
      lag_count: asInteger(inWindow(sum(ingestStats.lagCount))),
      lag_max_ms: asDouble(inWindow(max(ingestStats.lagMaxMs))),
    })
    .from(ingestStats)
    .where(eq(ingestStats.tenantId, tenantId))
    .groupBy(ingestStats.agentId, ingestStats.kind);
  return foldRows(rows);
}

/** `expression` as an `int`, which the driver reads as a number (a `sum` is a `bigint` or `numeric`). */
function asInteger(expression: SQL): SQL<number | null> {
  return sql<number | null>`(${expression})::int`;
}

/** `expression` as a `float8`, which the driver reads as a number: a lag total can pass 2^31 ms. */
function asDouble(expression: SQL): SQL<number | null> {
  return sql<number | null>`(${expression})::float8`;
}

/** Pure part of [`loadIngestHealth`]: one entry per agent, summed over its kinds. */
export function foldRows(rows: Row[]): Map<string, AgentIngestHealth> {
  const byAgent = new Map<string, AgentAccumulator>();
  for (const row of rows) {
    let accumulator = byAgent.get(row.agent_id);
    if (!accumulator) {
      accumulator = emptyAccumulator(row.agent_id);
      byAgent.set(row.agent_id, accumulator);
    }
    addRow(accumulator, row);
  }
  return new Map(Array.from(byAgent, ([agentId, accumulator]) => [agentId, withLagMean(accumulator)]));
}

/** An agent's health while its rows are folded: the mean lag needs the totals, not the means. */
type AgentAccumulator = { health: AgentIngestHealth; lagSumMs: number; lagCount: number };

function emptyAccumulator(agentId: string): AgentAccumulator {
  return {
    health: {
      agentId,
      lastAccepted: { events: null, detection: null, beacon: null },
      refused4xx: 0,
      refused5xx: 0,
      skipped: 0,
      lagMeanMs: null,
      lagMaxMs: null,
    },
    lagSumMs: 0,
    lagCount: 0,
  };
}

function isIngestKind(kind: string): kind is IngestKind {
  return (INGEST_KINDS as readonly string[]).includes(kind);
}

function addRow(accumulator: AgentAccumulator, row: Row): void {
  const { health } = accumulator;
  if (isIngestKind(row.kind)) health.lastAccepted[row.kind] = row.last_accepted_at?.toISOString() ?? null;
  health.refused4xx += row.refused_4xx ?? 0;
  health.refused5xx += row.refused_5xx ?? 0;
  health.skipped += row.skipped ?? 0;
  if (row.lag_max_ms !== null) health.lagMaxMs = Math.max(health.lagMaxMs ?? 0, Number(row.lag_max_ms));
  accumulator.lagSumMs += Number(row.lag_sum_ms ?? 0);
  accumulator.lagCount += Number(row.lag_count ?? 0);
}

function withLagMean({ health, lagSumMs, lagCount }: AgentAccumulator): AgentIngestHealth {
  return lagCount > 0 ? { ...health, lagMeanMs: lagSumMs / lagCount } : health;
}

/** Drops hourly rows older than the retention; returns how many. */
export async function pruneIngestStats(
  db: Executor,
  now: Date,
  retentionDays = DEFAULT_INGEST_STATS_RETENTION_DAYS
): Promise<number> {
  const olderThan = new Date(now.getTime() - retentionDays * DAY_MS);
  return (await db.delete(ingestStats).where(lt(ingestStats.bucket, olderThan))).rowCount ?? 0;
}
