import { and, asc, eq, lt } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { hunts, notifications } from "@/lib/db/schema";
import { channelView } from "./channels";
import { listTenantChannels, undeliveredOf } from "./channel-store";
import { failedCounts, type FailedRowCounts } from "./outbox";
import { currentKey } from "./secret";

export type { FailedRowCounts };

/** Rows that have waited this long without a first attempt mean the outbox is backed up. */
const BACKED_UP_AFTER_MS = 5 * 60 * 1000;

export type WebhookView = ReturnType<typeof channelView> & { failed: FailedRowCounts };

/** Undelivered notifications of a tenant, and how many of them were never attempted for too long. */
export type OutboxBacklog = { waiting: number; stuck: number };

export type HuntChoice = { id: string; name: string };

export type NotificationsView = {
  webhooks: WebhookView[];
  backlog: OutboxBacklog;
  /** The hunts a new webhook can follow; only an admin, who can add one, is given them. */
  hunts: HuntChoice[];
  /** False when the server has no NOTIFY_SECRET_KEY, so no webhook can be added. */
  secretKeyConfigured: boolean;
};

const NO_FAILED_ROWS: FailedRowCounts = { resendable: 0, superseded: 0 };

/** Everything the notifications page shows for one tenant. */
export async function loadNotificationsView(
  db: Executor,
  tenantId: string,
  isAdmin: boolean,
  now: Date
): Promise<NotificationsView> {
  const [channels, failed, backlog, huntChoices] = await Promise.all([
    listTenantChannels(db, tenantId),
    failedCounts(db, tenantId),
    loadOutboxBacklog(db, tenantId, now),
    isAdmin ? loadHuntChoices(db, tenantId) : [],
  ]);
  const webhooks = channels.map((channel) => ({ ...channelView(channel), failed: failed.get(channel.id) ?? NO_FAILED_ROWS }));
  return { webhooks, backlog, hunts: huntChoices, secretKeyConfigured: currentKey() !== null };
}

async function loadOutboxBacklog(db: Executor, tenantId: string, now: Date): Promise<OutboxBacklog> {
  const undelivered = undeliveredOf(tenantId);
  const [waiting, stuck] = await Promise.all([
    db.$count(notifications, undelivered),
    db.$count(
      notifications,
      and(undelivered, eq(notifications.attempts, 0), lt(notifications.createdAt, new Date(now.getTime() - BACKED_UP_AFTER_MS)))
    ),
  ]);
  return { waiting, stuck };
}

function loadHuntChoices(db: Executor, tenantId: string): Promise<HuntChoice[]> {
  return db.select({ id: hunts.id, name: hunts.name }).from(hunts).where(eq(hunts.tenantId, tenantId)).orderBy(asc(hunts.name));
}
