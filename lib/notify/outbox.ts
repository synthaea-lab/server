import { randomUUID } from "node:crypto";
import { Prisma, type NotificationChannel, type PrismaClient } from "@prisma/client";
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

type Db = Pick<PrismaClient, "notificationChannel" | "notification" | "$transaction">;

export interface EnqueueInput {
  tenantId: string;
  event: NotifyEvent;
  /** The agent id or the hunt id. */
  subject: string;
  /** Subject block and the few fields of the state change: no detection contents (point 5). */
  data: Prisma.InputJsonObject;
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
  return db.$transaction(async (tx) => {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`notify:${channel.id}:${input.subject}`}))`);

    if (input.event !== "host.recovered") {
      const cooldownMs = Math.max(channel.cooldownSeconds, CRON_PERIOD_SECONDS) * 1000;
      const blocking = await tx.notification.findFirst({
        where: {
          channelId: channel.id,
          event: input.event,
          subject: input.subject,
          failedAt: null,
          OR: [{ deliveredAt: null }, { deliveredAt: { gt: new Date(now.getTime() - cooldownMs) } }],
        },
        select: { id: true },
      });
      if (blocking) return 0;
    }

    const last = await tx.notification.aggregate({
      where: { channelId: channel.id, subject: input.subject },
      _max: { seq: true },
    });
    const id = randomUUID();
    const seq = (last._max.seq ?? 0) + 1;
    const payload: Prisma.InputJsonObject = {
      id,
      event: input.event,
      tenant: input.tenantId,
      occurred_at: (input.occurredAt ?? now).toISOString(),
      seq,
      ...input.data,
    };
    await tx.notification.create({
      data: {
        id,
        tenantId: input.tenantId,
        channelId: channel.id,
        event: input.event,
        subject: input.subject,
        seq,
        nextAttemptAt: now,
        payload,
      },
    });
    return 1;
  });
}

/**
 * For every channel of the tenant that is subscribed to the event (and, for a hunt event, lists
 * the hunt), `enqueueForChannel`. A paused channel keeps queuing. Returns how many rows were written.
 */
export async function enqueue(db: Db, input: EnqueueInput, now = new Date()): Promise<number> {
  const channels = await db.notificationChannel.findMany({
    where: {
      tenantId: input.tenantId,
      kind: "webhook",
      status: { in: ["active", "paused"] },
      events: { has: input.event },
      ...(input.event === "hunt.new_matches" ? { huntIds: { has: input.subject } } : {}),
    },
  });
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
  db: Pick<PrismaClient, "$queryRaw">,
  now: Date,
  opts: { perTenant?: number; limit?: number } = {}
): Promise<Claimed[]> {
  const perTenant = opts.perTenant ?? PER_TENANT_PER_TICK;
  const limit = opts.limit ?? 200;
  const until = new Date(now.getTime() + LEASE_MS);
  const leaseId = randomUUID();
  return db.$queryRaw<Claimed[]>(Prisma.sql`
    UPDATE notifications n
       SET locked_until = ${until}, lease_id = ${leaseId}
      FROM (
        SELECT r.id, r.rn, r.next_attempt_at
          FROM (
            SELECT q.id, q.next_attempt_at,
                   row_number() OVER (PARTITION BY q.tenant_id ORDER BY q.next_attempt_at, q.created_at) AS rn
              FROM notifications q
              JOIN notification_channels c ON c.id = q.channel_id
             WHERE q.delivered_at IS NULL
               AND q.failed_at IS NULL
               AND q.next_attempt_at <= ${now}
               AND (q.locked_until IS NULL OR q.locked_until < ${now})
               AND c.status = 'active'
               AND NOT EXISTS (
                 SELECT 1 FROM notifications e
                  WHERE e.channel_id = q.channel_id
                    AND e.subject = q.subject
                    AND e.seq < q.seq
                    AND e.delivered_at IS NULL
                    AND e.failed_at IS NULL)
          ) r
         WHERE r.rn <= ${perTenant}
         ORDER BY r.rn, r.next_attempt_at
         LIMIT ${limit}
      ) pick
     WHERE n.id = pick.id
       AND n.delivered_at IS NULL
       AND n.failed_at IS NULL
       AND (n.locked_until IS NULL OR n.locked_until < ${now})
       AND n.id IN (SELECT id FROM notifications WHERE id = pick.id FOR UPDATE SKIP LOCKED)
    RETURNING n.id, n.tenant_id AS "tenantId", n.channel_id AS "channelId", n.attempts, n.payload,
              n.lease_id AS "leaseId"`);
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
  db: PrismaClient,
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
  const channel = await db.notificationChannel.findUnique({ where: { id: row.channelId } });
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
  write(data: Prisma.NotificationUncheckedUpdateManyInput): Promise<boolean>;
  /** Gives the row back to the queue, with `data` written alongside. */
  release(data?: Prisma.NotificationUncheckedUpdateManyInput): Promise<boolean>;
}

function leaseOf(db: PrismaClient, row: Claimed): Lease {
  const write = async (data: Prisma.NotificationUncheckedUpdateManyInput) =>
    (await db.notification.updateMany({ where: { id: row.id, leaseId: row.leaseId }, data })).count === 1;
  return {
    write,
    release: (data = {}) => write({ lockedUntil: null, leaseId: null, ...data }),
  };
}

async function isOverTenantRate(db: PrismaClient, tenantId: string, now: Date): Promise<boolean> {
  const sentInWindow = await db.notification.count({
    where: { tenantId, lastAttemptAt: { gt: new Date(now.getTime() - RATE_WINDOW_MS) } },
  });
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
  db: PrismaClient,
  lease: Lease,
  channel: NotificationChannel,
  attempt: Attempt,
  outcome: DeliveryOutcome
): Promise<Outcome> {
  if (!(await lease.write(rowUpdateFor(attempt, outcome)))) return "lost";
  await db.notificationChannel.update({ where: { id: channel.id }, data: channelUpdateFor(attempt, outcome) });
  if (outcome.kind === "failed") await pauseAfterRepeatedFailures(db, channel);
  return outcome.kind;
}

function rowUpdateFor(attempt: Attempt, outcome: DeliveryOutcome): Prisma.NotificationUncheckedUpdateManyInput {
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

function channelUpdateFor(attempt: Attempt, outcome: DeliveryOutcome): Prisma.NotificationChannelUpdateInput {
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
async function pauseAfterRepeatedFailures(db: PrismaClient, channel: NotificationChannel): Promise<void> {
  const since = [channel.lastDeliveredAt, channel.pauseCountFrom]
    .filter((d): d is Date => d !== null)
    .sort((x, y) => y.getTime() - x.getTime())[0];
  const failedSince = await db.notification.count({
    where: { channelId: channel.id, failedAt: { not: null, ...(since ? { gt: since } : {}) } },
  });
  if (failedSince >= PAUSE_AFTER_FAILED_ROWS) {
    await db.notificationChannel.update({ where: { id: channel.id }, data: { status: "paused" } });
  }
}

/**
 * Housekeeping, once per tick: delivered rows go after 30 days, failed rows after 90, a
 * rotation's previous secret is forgotten once its 24 hours are over, and the secrets and URLs
 * sealed under an older server key are sealed again under the current one (a few channels a
 * tick), so an old key can be retired.
 */
export async function purge(db: PrismaClient, now: Date, env: Env = process.env) {
  const day = 86_400_000;
  const deliveredBefore = new Date(now.getTime() - RETENTION_DELIVERED_DAYS * day);
  const failedBefore = new Date(now.getTime() - RETENTION_FAILED_DAYS * day);
  // The newest row of each (channel, subject) is never deleted, whatever its age: `seq` is
  // allocated as max(seq) + 1 over the rows that remain, and a receiver applies an event only if
  // its `seq` is above the last it applied, so a subject whose rows were all purged would start
  // again at 1 and its next event would be discarded as stale. One row per (channel, subject) is
  // the bound; the console and the history are unaffected.
  const superseded = Prisma.sql`EXISTS (
    SELECT 1 FROM notifications l
     WHERE l.channel_id = n.channel_id AND l.subject = n.subject AND l.seq > n.seq)`;
  const delivered = await db.$executeRaw(
    Prisma.sql`DELETE FROM notifications n WHERE n.delivered_at < ${deliveredBefore} AND ${superseded}`
  );
  const failed = await db.$executeRaw(
    Prisma.sql`DELETE FROM notifications n WHERE n.failed_at < ${failedBefore} AND ${superseded}`
  );
  // What a channel was told about a host that no longer exists is not needed any more.
  const states = await db.$executeRaw(
    Prisma.sql`DELETE FROM notification_states s WHERE NOT EXISTS (SELECT 1 FROM agents a WHERE a.id = s.subject)`
  );
  const rotations = await db.notificationChannel.updateMany({
    where: { prevSecretUntil: { lt: now } },
    data: { prevSecretKeyId: null, prevSecretSealed: null, prevSecretUntil: null },
  });
  const rewrapped = await rewrapChannels(db, env);
  return { deliveredDeleted: delivered, failedDeleted: failed, statesDeleted: states, rotationsClosed: rotations.count, rewrapped };
}

/**
 * Seals again, under the current key, what an older key sealed. Returns how many channels changed.
 * The update names what was read (compare-and-set, like `deliverOne` with the lease id): a
 * rotation or an edit between the read and the write is not overwritten, the channel is simply
 * picked up on the next tick. A channel whose old key is gone is skipped and does not hold up the
 * others: the scan goes past it, up to `scan` channels.
 */
export async function rewrapChannels(
  db: PrismaClient,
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
function findStaleChannels(db: PrismaClient, keyId: string, cursor: string | undefined): Promise<NotificationChannel[]> {
  return db.notificationChannel.findMany({
    where: {
      OR: [
        { secretKeyId: { not: keyId } },
        { urlKeyId: { not: keyId } },
        { prevSecretKeyId: { not: null, notIn: [keyId] } },
      ],
    },
    orderBy: { id: "asc" },
    take: 50,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
}

/** Re-seals one channel, compare-and-set on what was read. True when the channel was written. */
async function rewrapChannel(
  db: PrismaClient,
  channel: NotificationChannel,
  env: Env,
  afterRead: ((channelId: string) => Promise<void>) | undefined
): Promise<boolean> {
  const data = resealedUnderCurrentKey(channel, env);
  if (!data) return false;
  if (afterRead) await afterRead(channel.id);
  const { count } = await db.notificationChannel.updateMany({
    where: {
      id: channel.id,
      secretSealed: channel.secretSealed,
      urlSealed: channel.urlSealed,
      prevSecretSealed: channel.prevSecretSealed,
    },
    data,
  });
  return count === 1;
}

/**
 * The channel's secret, URL and previous secret sealed again under the current key, or null when
 * the secret or the URL cannot be opened (an old key that is gone) or sealed. A previous secret
 * that cannot be opened or sealed is left as it is.
 */
function resealedUnderCurrentKey(channel: NotificationChannel, env: Env): Prisma.NotificationChannelUpdateManyMutationInput | null {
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
  db: PrismaClient,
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
          await db.notification.updateMany({ where: { id: r.id, leaseId: r.leaseId }, data: { lockedUntil: null, leaseId: null } });
          tally.released++;
        }
        return;
      }
      try {
        tally[await deliverOne(db, rows[i], now, deps)]++;
      } catch (error) {
        console.error("Notification delivery error:", rows[i].id, error);
        tally.errors++;
        await db.notification
          .updateMany({ where: { id: rows[i].id, leaseId: rows[i].leaseId }, data: { lockedUntil: null, leaseId: null } })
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
export async function resendFailed(db: Pick<PrismaClient, "$executeRaw">, channelId: string, now: Date): Promise<number> {
  return db.$executeRaw(Prisma.sql`
    UPDATE notifications n
       SET failed_at = NULL, attempts = 0, next_attempt_at = ${now}, locked_until = NULL, last_error = NULL
     WHERE n.channel_id = ${channelId}
       AND n.failed_at IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM notifications l
          WHERE l.channel_id = n.channel_id AND l.subject = n.subject AND l.seq > n.seq)`);
}

/** Per channel of a tenant: failed rows that can be sent again, and those superseded by a later row. */
export async function failedCounts(
  db: Pick<PrismaClient, "$queryRaw">,
  tenantId: string
): Promise<Map<string, { resendable: number; superseded: number }>> {
  const rows = await db.$queryRaw<{ channelId: string; resendable: bigint; superseded: bigint }[]>(Prisma.sql`
    SELECT n.channel_id AS "channelId",
           count(*) FILTER (WHERE NOT EXISTS (
             SELECT 1 FROM notifications l
              WHERE l.channel_id = n.channel_id AND l.subject = n.subject AND l.seq > n.seq)) AS resendable,
           count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM notifications l
              WHERE l.channel_id = n.channel_id AND l.subject = n.subject AND l.seq > n.seq)) AS superseded
      FROM notifications n
     WHERE n.tenant_id = ${tenantId} AND n.failed_at IS NOT NULL
     GROUP BY n.channel_id`);
  return new Map(rows.map((r) => [r.channelId, { resendable: Number(r.resendable), superseded: Number(r.superseded) }]));
}

/** A deleted hunt drops out of the hunt lists that hold it. */
export async function dropHuntFromChannels(
  db: Pick<PrismaClient, "$executeRaw">,
  tenantId: string,
  huntId: string
): Promise<void> {
  await db.$executeRaw(Prisma.sql`
    UPDATE notification_channels SET hunt_ids = array_remove(hunt_ids, ${huntId})
     WHERE tenant_id = ${tenantId} AND ${huntId} = ANY(hunt_ids)`);
}
