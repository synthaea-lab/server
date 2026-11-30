import type { PrismaClient } from "@prisma/client";
import { channelView } from "./channels";
import { failedCounts } from "./outbox";
import { currentKey } from "./secret";

/** Rows that have waited this long without a first attempt mean the outbox is backed up. */
const BACKED_UP_AFTER_MS = 5 * 60 * 1000;

export type FailedRowCounts = { resendable: number; superseded: number };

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
  db: PrismaClient,
  tenantId: string,
  isAdmin: boolean,
  now: Date
): Promise<NotificationsView> {
  const [channels, failed, backlog, hunts] = await Promise.all([
    db.notificationChannel.findMany({ where: { tenantId }, orderBy: { createdAt: "asc" } }),
    failedCounts(db, tenantId),
    loadOutboxBacklog(db, tenantId, now),
    isAdmin ? loadHuntChoices(db, tenantId) : [],
  ]);
  const webhooks = channels.map((channel) => ({ ...channelView(channel), failed: failed.get(channel.id) ?? NO_FAILED_ROWS }));
  return { webhooks, backlog, hunts, secretKeyConfigured: currentKey() !== null };
}

async function loadOutboxBacklog(db: PrismaClient, tenantId: string, now: Date): Promise<OutboxBacklog> {
  const undelivered = { tenantId, deliveredAt: null, failedAt: null };
  const [waiting, stuck] = await Promise.all([
    db.notification.count({ where: undelivered }),
    db.notification.count({
      where: { ...undelivered, attempts: 0, createdAt: { lt: new Date(now.getTime() - BACKED_UP_AFTER_MS) } },
    }),
  ]);
  return { waiting, stuck };
}

function loadHuntChoices(db: PrismaClient, tenantId: string): Promise<HuntChoice[]> {
  return db.hunt.findMany({ where: { tenantId }, select: { id: true, name: true }, orderBy: { name: "asc" } });
}
