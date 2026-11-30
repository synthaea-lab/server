import { Prisma, type NotificationChannel, type PrismaClient } from "@prisma/client";
import { CHANNELS_PER_TENANT } from "@/lib/notify/outbox";

/** Whether every id in `huntIds` names one of the tenant's hunts (true for none). */
export async function ownsEveryHunt(
  db: Pick<PrismaClient, "hunt">,
  tenantId: string,
  huntIds: string[]
): Promise<boolean> {
  if (huntIds.length === 0) return true;
  const own = await db.hunt.count({ where: { tenantId, id: { in: huntIds } } });
  return own === new Set(huntIds).size;
}

export type ChannelCreation =
  | { outcome: "created"; channel: NotificationChannel }
  | { outcome: "capReached" };

/**
 * Writes a tenant's new channel unless it already has `CHANNELS_PER_TENANT`. The cap is checked
 * and the channel written under one advisory lock per tenant, held until `tx` ends: two admins
 * adding the fifth and the sixth at once cannot both pass the count. The caller owns `tx`, so the
 * channel's audit row commits with it.
 */
export async function createChannelUnderCap(
  tx: Prisma.TransactionClient,
  channel: Prisma.NotificationChannelUncheckedCreateInput
): Promise<ChannelCreation> {
  await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`notify-channels:${channel.tenantId}`}))`);
  if ((await tx.notificationChannel.count({ where: { tenantId: channel.tenantId } })) >= CHANNELS_PER_TENANT) {
    return { outcome: "capReached" };
  }
  return { outcome: "created", channel: await tx.notificationChannel.create({ data: channel }) };
}
