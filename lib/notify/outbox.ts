import { randomUUID } from "node:crypto";
import { and, arrayContains, asc, count, eq, exists, gt, inArray, isNotNull, isNull, lt, lte, max, ne, notExists, or, sql, type SQL } from "drizzle-orm";
import { alias, QueryBuilder, type PgColumn } from "drizzle-orm/pg-core";
import type { Db, Executor, Tx } from "@/lib/db";
import { takeTransactionLock } from "@/lib/db/locks";
import { agents, notificationChannels, notifications, notificationStates } from "@/lib/db/schema";
import type { ChannelChanges, NotificationChannel } from "./channels";
import { guardOptionsFromEnv } from "./guard";
import { PAUSE_AFTER_FAILED_ROWS, RETENTION_DELIVERED_DAYS, RETENTION_FAILED_DAYS } from "./backoff";
import { classifyOutcome, type DeliveryOutcome } from "./delivery-outcome";
import { currentKey, openSecret, openUrl, sealSecret, sealUrl, type Env } from "./secret";
import { sendWebhook, type ErrorClass, type SendResult } from "./send";
import { signBody } from "./sign";

/**
 * The notification outbox (#863). Producing an event writes a row;
 * `deliverDue` (the cron) claims due rows under a lease and sends them. Nothing here is on
 * the request path of a beacon or a hunt run.
 */

export const EVENTS = ["host.degraded", "host.silent", "host.recovered", "hunt.new_matches"] as const;
export type NotifyEvent = (typeof EVENTS)[number];

/** The cron's period: a channel cooldown below it would mean nothing. */
export const CRON_PERIOD_SECONDS = 60;
/** A row is leased for longer than a tick can last, so a slow tick never sees its rows re-claimed. */
export const LEASE_MS = 5 * 60_000;
/** After this long a tick stops starting sends (an in-flight send ends within its own 10 s deadline). */
export const TICK_BUDGET_MS = 45_000;
/** Rows one tenant may have claimed in one tick: tenants are served round-robin. */
export const PER_TENANT_PER_TICK = 10;
export const TENANT_PER_MINUTE = 60;
export const CHANNELS_PER_TENANT = 5;

/** The advisory lock key of one channel and subject's check-and-insert (`enqueueForChannel`). */
export const NOTIFY_SUBJECT_LOCK_KEY = 86_300_001;

/** A JSON value a message carries. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

type NotificationChanges = Partial<typeof notifications.$inferInsert>;

/** Builds the subqueries a statement embeds; they run as part of that statement, on its client. */
const subquery = new QueryBuilder();

export interface EnqueueInput {
  tenantId: string;
  event: NotifyEvent;
  /** The agent id or the hunt id. */
  subject: string;
  /** Subject block and the few fields of the state change: no detection contents (point 5). */
  data: JsonObject;
  occurredAt?: Date;
}

/**
 * Writes the row for one channel, unless the same `(channel, event, subject)` is already waiting
 * or was delivered within the channel's cooldown (`host.recovered` always goes). Returns the
 * number of rows written (0 or 1): the caller advances the channel's state only when it is 1.
 */
export async function enqueueForChannel(
  db: Db,
  channel: Pick<NotificationChannel, "id" | "cooldownSeconds">,
  input: EnqueueInput,
  now = new Date()
): Promise<number> {
  // The check and the insert run under one advisory lock per (channel, subject): two overlapping
  // evaluations cannot both pass the check and write two rows with different ids.
  return db.transaction(async (tx) => {
    await takeTransactionLock(tx, NOTIFY_SUBJECT_LOCK_KEY, `${channel.id}:${input.subject}`);
    if (await isHeldBack(tx, channel, input, now)) return 0;
    await insertNextRow(tx, channel.id, input, now);
    return 1;
  });
}

/**
 * Whether the same `(channel, event, subject)` is already waiting, or was delivered within the
 * channel's cooldown. `host.recovered` is never held back.
 */
async function isHeldBack(
  tx: Tx,
  channel: Pick<NotificationChannel, "id" | "cooldownSeconds">,
  input: EnqueueInput,
  now: Date
): Promise<boolean> {
  if (input.event === "host.recovered") return false;
  const cooldownMs = Math.max(channel.cooldownSeconds, CRON_PERIOD_SECONDS) * 1000;
  const blocking = await tx
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.channelId, channel.id),
        eq(notifications.event, input.event),
        eq(notifications.subject, input.subject),
        isNull(notifications.failedAt),
        or(isNull(notifications.deliveredAt), gt(notifications.deliveredAt, new Date(now.getTime() - cooldownMs)))
      )
    )
    .limit(1);
  return blocking.length > 0;
}

/** Writes the channel and subject's next row, its `seq` one above the highest kept. */
async function insertNextRow(tx: Tx, channelId: string, input: EnqueueInput, now: Date): Promise<void> {
  const [last] = await tx
    .select({ seq: max(notifications.seq) })
    .from(notifications)
    .where(and(eq(notifications.channelId, channelId), eq(notifications.subject, input.subject)));
  const id = randomUUID();
  const seq = (last?.seq ?? 0) + 1;
  const payload: JsonObject = {
    id,
    event: input.event,
    tenant: input.tenantId,
    occurred_at: (input.occurredAt ?? now).toISOString(),
    seq,
    ...input.data,
  };
  await tx.insert(notifications).values({
    id,
    tenantId: input.tenantId,
    channelId,
    event: input.event,
    subject: input.subject,
    seq,
    nextAttemptAt: now,
    payload,
  });
}

/**
 * For every channel of the tenant that is subscribed to the event (and, for a hunt event, lists
 * the hunt), `enqueueForChannel`. A paused channel keeps queuing. Returns how many rows were written.
 */
export async function enqueue(db: Db, input: EnqueueInput, now = new Date()): Promise<number> {
  const channels = await db
    .select()
    .from(notificationChannels)
    .where(
      and(
        eq(notificationChannels.tenantId, input.tenantId),
        eq(notificationChannels.kind, "webhook"),
        inArray(notificationChannels.status, ["active", "paused"]),
        arrayContains(notificationChannels.events, [input.event]),
        input.event === "hunt.new_matches" ? arrayContains(notificationChannels.huntIds, [input.subject]) : undefined
      )
    );
  let written = 0;
  for (const channel of channels) written += await enqueueForChannel(db, channel, input, now);
  return written;
}

interface Claimed {
  id: string;
  tenantId: string;
  channelId: string;
  attempts: number;
  payload: unknown;
  leaseId: string;
}

/**
 * Claims due rows under a lease, tenants round-robin and at most `perTenant` rows each (so one
 * tenant's slow receivers do not delay the others). A row waits behind an earlier *pending* row
 * of the same channel and subject (so `host.recovered` never overtakes a `host.degraded` that
 * is backing off); a row that has reached `failed` no longer blocks. Rows of a paused or
 * disabled channel are not claimed.
 *
 * `FOR UPDATE` cannot sit in the same query as a window function, so the ranking is a first
 * pass and the lock is taken in the second, which checks the conditions again.
 *
 * Two claimers running at once never take the same row: the second either skips a row the first
 * holds (`SKIP LOCKED`) or, once the first commits, finds its lease in force when PostgreSQL
 * re-checks the condition on the updated row. Both rank from the same snapshot, though, so the
 * second may pick the rows the first took and claim fewer than are due, even none; those wait
 * for the next tick. A claim is at most once, not as many as could be.
 */
export async function claimDue(
  db: Executor,
  now: Date,
  opts: { perTenant?: number; limit?: number } = {}
): Promise<Claimed[]> {
  const pick = dueRowsToClaim(now, opts.perTenant ?? PER_TENANT_PER_TICK, opts.limit ?? 200);
  const leaseId = randomUUID();
  const locked = alias(notifications, "locked");
  const claimed = await db
    .update(notifications)
    .set({ lockedUntil: new Date(now.getTime() + LEASE_MS), leaseId })
    .from(pick)
    .where(
      and(
        eq(notifications.id, pick.id),
        isUnclaimed(notifications, now),
        inArray(
          notifications.id,
          subquery.select({ id: locked.id }).from(locked).where(eq(locked.id, pick.id)).for("update", { skipLocked: true })
        )
      )
    )
    .returning({
      id: notifications.id,
      tenantId: notifications.tenantId,
      channelId: notifications.channelId,
      attempts: notifications.attempts,
      payload: notifications.payload,
    });
  return claimed.map((row) => ({ ...row, leaseId }));
}

/** The columns of a `notifications` row, of the table or of an alias of it. */
type NotificationRow = Record<keyof typeof notifications.$inferSelect, PgColumn>;

/** Neither delivered nor failed, and no tick's lease is in force on it. */
function isUnclaimed(row: NotificationRow, now: Date): SQL | undefined {
  return and(isNull(row.deliveredAt), isNull(row.failedAt), or(isNull(row.lockedUntil), lt(row.lockedUntil, now)));
}

/**
 * The first pass of `claimDue`: the ids of the due rows, ranked per tenant, at most `perTenant`
 * of each and `limit` in all. The ranking is `row_number()`, a window function the query builder
 * has no call for.
 */
function dueRowsToClaim(now: Date, perTenant: number, limit: number) {
  const due = alias(notifications, "due");
  const ranked = subquery
    .select({
      id: due.id,
      nextAttemptAt: due.nextAttemptAt,
      rank: sql<number>`row_number() over (partition by ${due.tenantId} order by ${due.nextAttemptAt}, ${due.createdAt})`.as("rank"),
    })
    .from(due)
    .innerJoin(notificationChannels, eq(notificationChannels.id, due.channelId))
    .where(
      and(
        isUnclaimed(due, now),
        lte(due.nextAttemptAt, now),
        eq(notificationChannels.status, "active"),
        notExists(earlierPendingRow(due))
      )
    )
    .as("ranked");
  return subquery
    .select({ id: ranked.id })
    .from(ranked)
    .where(lte(ranked.rank, perTenant))
    .orderBy(asc(ranked.rank), asc(ranked.nextAttemptAt))
    .limit(limit)
    .as("pick");
}

/** A pending row of the same channel and subject with a lower `seq`: `row` waits behind it. */
function earlierPendingRow(row: NotificationRow) {
  const earlier = alias(notifications, "earlier");
  return subquery
    .select({ id: earlier.id })
    .from(earlier)
    .where(
      and(
        eq(earlier.channelId, row.channelId),
        eq(earlier.subject, row.subject),
        lt(earlier.seq, row.seq),
        isNull(earlier.deliveredAt),
        isNull(earlier.failedAt)
      )
    );
}

/** A row of the same channel and subject with a higher `seq`: it supersedes `notifications`' row. */
function laterRow() {
  const later = alias(notifications, "later");
  return subquery
    .select({ id: later.id })
    .from(later)
    .where(and(eq(later.channelId, notifications.channelId), eq(later.subject, notifications.subject), gt(later.seq, notifications.seq)));
}

export type Sender = (url: string, body: string, headers: Record<string, string>) => Promise<SendResult>;

export interface DeliverDeps {
  send?: Sender;
  env?: Env;
}

export type Outcome = "delivered" | "retry" | "failed" | "deferred" | "paused" | "lost";

/** The window `TENANT_PER_MINUTE` counts sends over, and how long an over-rate row waits. */
const RATE_WINDOW_MS = 60_000;
/** The `User-Agent` of every send, so a receiver can tell the outbox's requests apart. */
const USER_AGENT = "synthaea-notify/1";
/** What a failed send is recorded as when the sender named no error class. */
const DEFAULT_ERROR_CLASS: ErrorClass = "connect";
const MS_PER_SECOND = 1000;

/**
 * Sends one claimed row and records the outcome. Never stores the response body. Every write
 * to the row names the claim (`leaseId`): if the lease ran out and another tick took the row
 * over, this tick's write matches nothing and the outcome is "lost", not an overwrite.
 */
export async function deliverOne(
  db: Executor,
  row: Claimed,
  now: Date,
  deps: DeliverDeps = {}
): Promise<Outcome> {
  const env = deps.env ?? process.env;
  const lease = leaseOf(db, row);
  if (await isOverTenantRate(db, row.tenantId, now)) {
    // Over the tenant's rate: the row waits, it is not dropped.
    await lease.release({ nextAttemptAt: new Date(now.getTime() + RATE_WINDOW_MS) });
    return "deferred";
  }
  const [channel] = await db.select().from(notificationChannels).where(eq(notificationChannels.id, row.channelId));
  if (!channel || channel.status !== "active") {
    await lease.release();
    return "deferred";
  }
  const result = await sendRow(row, channel, now, { ...deps, env });
  const attempt: Attempt = { result, attempts: row.attempts + 1, at: now };
  return applyOutcome(db, lease, channel, attempt, classifyOutcome(result, attempt.attempts));
}

/** Writes to a claimed row that match only while this tick still holds its lease. */
interface Lease {
  /** Whether the write matched the row: `false` once another tick took it over. */
  write(data: NotificationChanges): Promise<boolean>;
  /** Gives the row back to the queue, with `data` written alongside. */
  release(data?: NotificationChanges): Promise<boolean>;
}

function leaseOf(db: Executor, row: Pick<Claimed, "id" | "leaseId">): Lease {
  const write = async (data: NotificationChanges) => {
    const written = await db
      .update(notifications)
      .set(data)
      .where(and(eq(notifications.id, row.id), eq(notifications.leaseId, row.leaseId)));
    return written.rowCount === 1;
  };
  return {
    write,
    release: (data = {}) => write({ lockedUntil: null, leaseId: null, ...data }),
  };
}

async function isOverTenantRate(db: Executor, tenantId: string, now: Date): Promise<boolean> {
  const sentInWindow = await db.$count(
    notifications,
    and(eq(notifications.tenantId, tenantId), gt(notifications.lastAttemptAt, new Date(now.getTime() - RATE_WINDOW_MS)))
  );
  return sentInWindow >= TENANT_PER_MINUTE;
}

/** What a channel's sealed URL and secrets open to, under the server's keys. */
export type ChannelCredentials =
  | { kind: "open"; url: string; secrets: string[] }
  /** A key is missing or a ciphertext is not authentic. */
  | { kind: "unreadable" };

type SealedCredentials = Pick<
  NotificationChannel,
  "id" | "urlKeyId" | "urlSealed" | "secretKeyId" | "secretSealed" | "prevSecretKeyId" | "prevSecretSealed" | "prevSecretUntil"
>;

/**
 * The channel's URL and signing secrets. Rotation overlap: while the previous secret is still
 * valid, both sign (new first); a previous secret that no longer opens is left out.
 */
export function openChannelCredentials(channel: SealedCredentials, now: Date, env: Env): ChannelCredentials {
  const url = openUrl({ keyId: channel.urlKeyId, sealed: channel.urlSealed }, channel.id, env);
  const secret = openSecret({ keyId: channel.secretKeyId, sealed: channel.secretSealed }, channel.id, env);
  if (url === null || secret === null) return { kind: "unreadable" };
  const previous = openPreviousSecret(channel, now, env);
  return { kind: "open", url, secrets: previous === null ? [secret] : [secret, previous] };
}

function openPreviousSecret(channel: SealedCredentials, now: Date, env: Env): string | null {
  const { prevSecretKeyId, prevSecretSealed, prevSecretUntil } = channel;
  if (!prevSecretSealed || !prevSecretKeyId || !prevSecretUntil || prevSecretUntil <= now) return null;
  return openSecret({ keyId: prevSecretKeyId, sealed: prevSecretSealed }, channel.id, env);
}

/** Signs and sends the row's payload; credentials that do not open are a `blocked` send. */
async function sendRow(
  row: Claimed,
  channel: NotificationChannel,
  now: Date,
  deps: DeliverDeps & { env: Env }
): Promise<SendResult> {
  const credentials = openChannelCredentials(channel, now, deps.env);
  if (credentials.kind === "unreadable") return { ok: false, errorClass: "blocked" };
  const body = JSON.stringify(row.payload);
  // Signed now, not at the tick's start: a row late in a slow batch must still pass a receiver's
  // freshness window.
  const headers = {
    "X-Synthaea-Signature": signBody(credentials.secrets, body, Math.floor(Date.now() / MS_PER_SECOND)),
    "User-Agent": USER_AGENT,
  };
  const send: Sender = deps.send
    ?? ((url, sentBody, sentHeaders) =>
      sendWebhook(url, sentBody, sentHeaders, { ...guardOptionsFromEnv(deps.env), tenantId: channel.tenantId }));
  return send(credentials.url, body, headers);
}

/** One send attempt: its answer, the row's attempt count with it, and when it was made. */
interface Attempt {
  result: SendResult;
  attempts: number;
  at: Date;
}

/**
 * Records `outcome` on the row and its channel; a failed row may pause the channel. "lost" when
 * the lease ran out and the row is no longer this tick's to write.
 */
async function applyOutcome(
  db: Executor,
  lease: Lease,
  channel: NotificationChannel,
  attempt: Attempt,
  outcome: DeliveryOutcome
): Promise<Outcome> {
  if (!(await lease.write(rowUpdateFor(attempt, outcome)))) return "lost";
  await db.update(notificationChannels).set(channelUpdateFor(attempt, outcome)).where(eq(notificationChannels.id, channel.id));
  if (outcome.kind === "failed") await pauseAfterRepeatedFailures(db, channel);
  return outcome.kind;
}

function rowUpdateFor(attempt: Attempt, outcome: DeliveryOutcome): NotificationChanges {
  const base = {
    attempts: attempt.attempts,
    lastAttemptAt: attempt.at,
    lastStatus: attempt.result.statusCode ?? null,
    lockedUntil: null,
    leaseId: null,
    lastError: errorOf(attempt.result),
  };
  switch (outcome.kind) {
    case "delivered":
      return { ...base, deliveredAt: attempt.at };
    case "paused":
      // The row is kept and goes out, oldest first, when an admin re-enables the channel.
      return { ...base, nextAttemptAt: attempt.at };
    case "retry":
      return { ...base, nextAttemptAt: new Date(attempt.at.getTime() + outcome.delayMs) };
    case "failed":
      return { ...base, failedAt: attempt.at };
  }
}

function channelUpdateFor(attempt: Attempt, outcome: DeliveryOutcome): ChannelChanges {
  const last = { lastStatusCode: attempt.result.statusCode ?? null, lastError: errorOf(attempt.result) };
  switch (outcome.kind) {
    case "delivered":
      return { ...last, lastDeliveredAt: attempt.at };
    case "paused":
      return { ...last, status: "paused" };
    case "retry":
    case "failed":
      return last;
  }
}

function errorOf(result: SendResult): string | null {
  return result.ok ? null : (result.errorClass ?? DEFAULT_ERROR_CLASS);
}

/**
 * `PAUSE_AFTER_FAILED_ROWS` failed rows in a row pause the channel: counted from the last
 * delivery, or from the last re-enable if that is later (otherwise one new failure after a
 * re-enable would pause it again); its rows stay queued.
 */
async function pauseAfterRepeatedFailures(db: Executor, channel: NotificationChannel): Promise<void> {
  const since = [channel.lastDeliveredAt, channel.pauseCountFrom]
    .filter((d): d is Date => d !== null)
    .sort((x, y) => y.getTime() - x.getTime())[0];
  const failedSince = await db.$count(
    notifications,
    and(
      eq(notifications.channelId, channel.id),
      isNotNull(notifications.failedAt),
      since ? gt(notifications.failedAt, since) : undefined
    )
  );
  if (failedSince >= PAUSE_AFTER_FAILED_ROWS) {
    await db.update(notificationChannels).set({ status: "paused" }).where(eq(notificationChannels.id, channel.id));
  }
}

/**
 * Housekeeping, once per tick: delivered rows go after 30 days, failed rows after 90, a
 * rotation's previous secret is forgotten once its 24 hours are over, and the secrets and URLs
 * sealed under an older server key are sealed again under the current one (a few channels a
 * tick), so an old key can be retired.
 */
export async function purge(db: Executor, now: Date, env: Env = process.env) {
  const day = 86_400_000;
  // The newest row of each (channel, subject) is never deleted, whatever its age: `seq` is
  // allocated as max(seq) + 1 over the rows that remain, and a receiver applies an event only if
  // its `seq` is above the last it applied, so a subject whose rows were all purged would start
  // again at 1 and its next event would be discarded as stale. One row per (channel, subject) is
  // the bound; the console and the history are unaffected.
  const delivered = await deleteSupersededRows(db, lt(notifications.deliveredAt, new Date(now.getTime() - RETENTION_DELIVERED_DAYS * day)));
  const failed = await deleteSupersededRows(db, lt(notifications.failedAt, new Date(now.getTime() - RETENTION_FAILED_DAYS * day)));
  // What a channel was told about a host that no longer exists is not needed any more.
  const states = await db
    .delete(notificationStates)
    .where(notExists(subquery.select({ id: agents.id }).from(agents).where(eq(agents.id, notificationStates.subject))));
  const rotations = await db
    .update(notificationChannels)
    .set({ prevSecretKeyId: null, prevSecretSealed: null, prevSecretUntil: null })
    .where(lt(notificationChannels.prevSecretUntil, now));
  const rewrapped = await rewrapChannels(db, env);
  return {
    deliveredDeleted: delivered,
    failedDeleted: failed,
    statesDeleted: states.rowCount ?? 0,
    rotationsClosed: rotations.rowCount ?? 0,
    rewrapped,
  };
}

/** Deletes the rows `aged` matches that a later row of their channel and subject supersedes. */
async function deleteSupersededRows(db: Executor, aged: SQL): Promise<number> {
  const deleted = await db.delete(notifications).where(and(aged, exists(laterRow())));
  return deleted.rowCount ?? 0;
}

/**
 * Seals again, under the current key, what an older key sealed. Returns how many channels changed.
 * The update names what was read (compare-and-set, like `deliverOne` with the lease id): a
 * rotation or an edit between the read and the write is not overwritten, the channel is simply
 * picked up on the next tick. A channel whose old key is gone is skipped and does not hold up the
 * others: the scan goes past it, up to `scan` channels.
 */
export async function rewrapChannels(
  db: Executor,
  env: Env = process.env,
  limit = 20,
  scan = 500,
  /** Test seam: runs between a channel being read and being written. */
  afterRead?: (channelId: string) => Promise<void>
): Promise<number> {
  const key = currentKey(env);
  if (!key) return 0;
  let changed = 0;
  let seen = 0;
  let cursor: string | undefined;
  while (changed < limit && seen < scan) {
    const stale = await findStaleChannels(db, key.id, cursor);
    if (stale.length === 0) break;
    cursor = stale[stale.length - 1].id;
    for (const channel of stale) {
      seen++;
      if (await rewrapChannel(db, channel, env, afterRead)) changed++;
      if (changed >= limit) break;
    }
  }
  return changed;
}

/** One page, in id order after `cursor`, of the channels something not sealed under `keyId` holds. */
function findStaleChannels(db: Executor, keyId: string, cursor: string | undefined): Promise<NotificationChannel[]> {
  return db
    .select()
    .from(notificationChannels)
    .where(
      and(
        or(
          ne(notificationChannels.secretKeyId, keyId),
          ne(notificationChannels.urlKeyId, keyId),
          and(isNotNull(notificationChannels.prevSecretKeyId), ne(notificationChannels.prevSecretKeyId, keyId))
        ),
        cursor ? gt(notificationChannels.id, cursor) : undefined
      )
    )
    .orderBy(asc(notificationChannels.id))
    .limit(50);
}

/** Re-seals one channel, compare-and-set on what was read. True when the channel was written. */
async function rewrapChannel(
  db: Executor,
  channel: NotificationChannel,
  env: Env,
  afterRead: ((channelId: string) => Promise<void>) | undefined
): Promise<boolean> {
  const data = resealedUnderCurrentKey(channel, env);
  if (!data) return false;
  if (afterRead) await afterRead(channel.id);
  const written = await db
    .update(notificationChannels)
    .set(data)
    .where(
      and(
        eq(notificationChannels.id, channel.id),
        eq(notificationChannels.secretSealed, channel.secretSealed),
        eq(notificationChannels.urlSealed, channel.urlSealed),
        equalsOrIsNull(notificationChannels.prevSecretSealed, channel.prevSecretSealed)
      )
    );
  return written.rowCount === 1;
}

/** `column = value`, or `column IS NULL` for a null `value` (where `=` would match nothing). */
function equalsOrIsNull(column: PgColumn, value: string | null): SQL {
  return value === null ? isNull(column) : eq(column, value);
}

/**
 * The channel's secret, URL and previous secret sealed again under the current key, or null when
 * the secret or the URL cannot be opened (an old key that is gone) or sealed. A previous secret
 * that cannot be opened or sealed is left as it is.
 */
function resealedUnderCurrentKey(channel: NotificationChannel, env: Env): ChannelChanges | null {
  const secret = openSecret({ keyId: channel.secretKeyId, sealed: channel.secretSealed }, channel.id, env);
  const url = openUrl({ keyId: channel.urlKeyId, sealed: channel.urlSealed }, channel.id, env);
  if (secret === null || url === null) return null;
  const s = sealSecret(secret, channel.id, env);
  const u = sealUrl(url, channel.id, env);
  if (!s || !u) return null;
  return { secretKeyId: s.keyId, secretSealed: s.sealed, urlKeyId: u.keyId, urlSealed: u.sealed, ...resealedPreviousSecret(channel, env) };
}

function resealedPreviousSecret(channel: NotificationChannel, env: Env): Partial<{ prevSecretKeyId: string; prevSecretSealed: string }> {
  if (!channel.prevSecretKeyId || !channel.prevSecretSealed) return {};
  const previous = openSecret({ keyId: channel.prevSecretKeyId, sealed: channel.prevSecretSealed }, channel.id, env);
  const sealed = previous === null ? null : sealSecret(previous, channel.id, env);
  return sealed ? { prevSecretKeyId: sealed.keyId, prevSecretSealed: sealed.sealed } : {};
}

/** How many tenants are served at once: a slow receiver stalls its own tenant, not the others. */
export const TENANT_CONCURRENCY = 8;

/**
 * One cron tick: claim and deliver what is due, within the tick's budget. Tenants run in
 * parallel, each tenant's rows in order; one row's error is logged and the lease released, it
 * does not end the tick.
 */
export async function deliverDue(
  db: Executor,
  now = new Date(),
  deps: DeliverDeps & { budgetMs?: number } = {}
) {
  const started = Date.now();
  const budget = deps.budgetMs ?? TICK_BUDGET_MS;
  const claimed = await claimDue(db, now);
  const tally = { claimed: claimed.length, delivered: 0, retry: 0, failed: 0, deferred: 0, paused: 0, lost: 0, released: 0, errors: 0 };

  const byTenant = new Map<string, Claimed[]>();
  for (const r of claimed) byTenant.set(r.tenantId, [...(byTenant.get(r.tenantId) ?? []), r]);
  const queue = Array.from(byTenant.values());

  const runTenant = async (rows: Claimed[]) => {
    for (let i = 0; i < rows.length; i++) {
      if (Date.now() - started > budget) {
        // Out of time: stop sending and give the rest back, so the next tick takes them.
        for (const r of rows.slice(i)) {
          await leaseOf(db, r).release();
          tally.released++;
        }
        return;
      }
      try {
        tally[await deliverOne(db, rows[i], now, deps)]++;
      } catch (error) {
        console.error("Notification delivery error:", rows[i].id, error);
        tally.errors++;
        await leaseOf(db, rows[i])
          .release()
          .catch(() => undefined);
      }
    }
  };
  const worker = async () => {
    for (let rows = queue.shift(); rows; rows = queue.shift()) await runTenant(rows);
  };
  await Promise.all(Array.from({ length: Math.min(TENANT_CONCURRENCY, queue.length) }, worker));
  return tally;
}

/**
 * Puts the channel's `failed` rows back in the queue, except those a later row of the same
 * subject has superseded: a receiver applies an event only if its `seq` is above the last it
 * applied, so sending an old failed state again after a newer one is noise at best.
 */
export async function resendFailed(db: Executor, channelId: string, now: Date): Promise<number> {
  const requeued = await db
    .update(notifications)
    .set({ failedAt: null, attempts: 0, nextAttemptAt: now, lockedUntil: null, lastError: null })
    .where(and(eq(notifications.channelId, channelId), isNotNull(notifications.failedAt), notExists(laterRow())));
  return requeued.rowCount ?? 0;
}

export type FailedRowCounts = { resendable: number; superseded: number };

/** Per channel of a tenant: failed rows that can be sent again, and those superseded by a later row. */
export async function failedCounts(db: Executor, tenantId: string): Promise<Map<string, FailedRowCounts>> {
  const superseded = exists(laterRow()).mapWith((value: unknown) => value === true);
  const groups = await db
    .select({ channelId: notifications.channelId, superseded, rows: count() })
    .from(notifications)
    .where(and(eq(notifications.tenantId, tenantId), isNotNull(notifications.failedAt)))
    .groupBy(notifications.channelId, superseded);
  const counts = new Map<string, FailedRowCounts>();
  for (const group of groups) {
    const channel = counts.get(group.channelId) ?? { resendable: 0, superseded: 0 };
    channel[group.superseded ? "superseded" : "resendable"] += group.rows;
    counts.set(group.channelId, channel);
  }
  return counts;
}

/**
 * A deleted hunt drops out of the hunt lists that hold it. `array_remove` is an expression the
 * query builder has no call for.
 */
export async function dropHuntFromChannels(db: Executor, tenantId: string, huntId: string): Promise<void> {
  await db
    .update(notificationChannels)
    .set({ huntIds: sql<string[]>`array_remove(${notificationChannels.huntIds}, ${huntId})` })
    .where(and(eq(notificationChannels.tenantId, tenantId), arrayContains(notificationChannels.huntIds, [huntId])));
}
