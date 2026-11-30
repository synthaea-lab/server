import { and, asc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import type { Executor, Tx } from "@/lib/db";
import { takeTransactionLock } from "@/lib/db/locks";
import { hunts, notificationChannels, notifications } from "@/lib/db/schema";
import type { NotificationChannel } from "@/lib/notify/channels";
import { CHANNELS_PER_TENANT } from "@/lib/notify/outbox";

/** The advisory lock key of a tenant's channel count and insert (`createChannelUnderCap`). */
const TENANT_CHANNELS_LOCK_KEY = 86_300_002;

/** The tenant's channels, oldest first. */
export function listTenantChannels(db: Executor, tenantId: string): Promise<NotificationChannel[]> {
  return db.select().from(notificationChannels).where(eq(notificationChannels.tenantId, tenantId)).orderBy(asc(notificationChannels.createdAt));
}

/** The tenant's channel `channelId`; none when it is another tenant's or does not exist. */
export async function findTenantChannel(db: Executor, tenantId: string, channelId: string): Promise<NotificationChannel | undefined> {
  const [channel] = await db
    .select()
    .from(notificationChannels)
    .where(and(eq(notificationChannels.id, channelId), eq(notificationChannels.tenantId, tenantId)))
    .limit(1);
  return channel;
}

/** The tenant's notifications that are neither delivered nor failed: its outbox backlog. */
export function undeliveredOf(tenantId: string): SQL | undefined {
  return and(eq(notifications.tenantId, tenantId), isNull(notifications.deliveredAt), isNull(notifications.failedAt));
}

/** Whether every id in `huntIds` names one of the tenant's hunts (true for none). */
export async function ownsEveryHunt(db: Executor, tenantId: string, huntIds: string[]): Promise<boolean> {
  if (huntIds.length === 0) return true;
  const own = await db.$count(hunts, and(eq(hunts.tenantId, tenantId), inArray(hunts.id, huntIds)));
  return own === new Set(huntIds).size;
}

export type NewChannel = typeof notificationChannels.$inferInsert;

export type ChannelCreation =
  | { outcome: "created"; channel: NotificationChannel }
  | { outcome: "capReached" };

/**
 * Writes a tenant's new channel unless it already has `CHANNELS_PER_TENANT`. The cap is checked
 * and the channel written under one advisory lock per tenant, held until `tx` ends: two admins
 * adding the fifth and the sixth at once cannot both pass the count. The caller owns `tx`, so the
 * channel's audit row commits with it.
 */
export async function createChannelUnderCap(tx: Tx, channel: NewChannel): Promise<ChannelCreation> {
  await takeTransactionLock(tx, TENANT_CHANNELS_LOCK_KEY, channel.tenantId);
  if ((await tx.$count(notificationChannels, eq(notificationChannels.tenantId, channel.tenantId))) >= CHANNELS_PER_TENANT) {
    return { outcome: "capReached" };
  }
  const [created] = await tx.insert(notificationChannels).values(channel).returning();
  return { outcome: "created", channel: created };
}
