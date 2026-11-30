/**
 * The row changes of the admin actions on a channel (`PATCH /api/notify/channels/{id}`). Pure:
 * the clock and the sealed secret come from the caller.
 */
import type { NotificationChannel, Prisma } from "@prisma/client";
import type { SealedSecret } from "@/lib/notify/secret";

/**
 * How long the previous signing secret keeps signing after a rotation, so a receiver that has
 * not switched yet keeps working (the header carries `v1=<new>,v1=<old>`); the delivery cron
 * forgets the old one after.
 */
export const PREVIOUS_SECRET_GRACE_MS = 24 * 3_600_000;

/** Re-activates a paused or disabled channel and restarts its count of consecutive failures. */
export function enabledChannel(now: Date): Prisma.NotificationChannelUpdateInput {
  return { status: "active", pauseCountFrom: now };
}

export const DISABLED_CHANNEL: Prisma.NotificationChannelUpdateInput = { status: "disabled" };

/** Signs with `sealed` from now on, keeping the current secret as the previous one for the grace period. */
export function rotatedSecret(
  current: Pick<NotificationChannel, "secretKeyId" | "secretSealed">,
  sealed: SealedSecret,
  now: Date
): { secretKeyId: string; secretSealed: string; prevSecretKeyId: string; prevSecretSealed: string; prevSecretUntil: Date } {
  return {
    secretKeyId: sealed.keyId,
    secretSealed: sealed.sealed,
    prevSecretKeyId: current.secretKeyId,
    prevSecretSealed: current.secretSealed,
    prevSecretUntil: new Date(now.getTime() + PREVIOUS_SECRET_GRACE_MS),
  };
}

export type SubscriptionUpdate = { events?: string[]; huntIds?: string[]; cooldownSeconds?: number };

/** The subscription fields an `update` names; the others keep their value. */
export function updatedSubscription({ events, huntIds, cooldownSeconds }: SubscriptionUpdate): Prisma.NotificationChannelUpdateInput {
  return {
    ...(events ? { events } : {}),
    ...(huntIds ? { huntIds } : {}),
    ...(cooldownSeconds ? { cooldownSeconds } : {}),
  };
}
