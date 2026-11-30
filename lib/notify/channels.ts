import { randomBytes } from "node:crypto";
import type { notificationChannels } from "@/lib/db/schema";
import { EVENTS } from "./outbox";

/** A row of `notification_channels`. */
export type NotificationChannel = typeof notificationChannels.$inferSelect;

/** What a write changes on a channel: the columns it names, the others keep their value. */
export type ChannelChanges = Partial<typeof notificationChannels.$inferInsert>;

/** A new signing secret, shown to the admin once. */
export function newSigningSecret(): string {
  return `whsec_${randomBytes(24).toString("hex")}`;
}

export function isEvent(e: string): boolean {
  return (EVENTS as readonly string[]).includes(e);
}

/**
 * What a signed-in member may see of a channel: that it exists and
 * whether it works. The URL is shown as its host only (it is stored sealed, its path is often a
 * credential); the secret and the ciphertexts never.
 */
export function channelView(c: NotificationChannel) {
  return {
    id: c.id,
    kind: c.kind,
    host: c.host,
    status: c.status,
    // The columns are nullable in the database; every write gives them a list.
    events: c.events ?? [],
    huntIds: c.huntIds ?? [],
    cooldownSeconds: c.cooldownSeconds,
    lastStatusCode: c.lastStatusCode,
    lastError: c.lastError,
    lastDeliveredAt: c.lastDeliveredAt,
    createdAt: c.createdAt,
  };
}
