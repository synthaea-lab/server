import { NextRequest, NextResponse } from "next/server";
import type { NotificationChannel, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireTenantAdmin } from "@/lib/access/admin-auth";
import { recordAudit } from "@/lib/audit";
import { invalidRequest } from "@/lib/http/handler";
import { EVENTS, CRON_PERIOD_SECONDS, resendFailed } from "@/lib/notify/outbox";
import { sealSecret } from "@/lib/notify/secret";
import { channelView, newSigningSecret } from "@/lib/notify/channels";
import { ownsEveryHunt } from "@/lib/notify/channel-store";
import { DISABLED_CHANNEL, enabledChannel, rotatedSecret, updatedSubscription } from "@/lib/notify/channel-changes";

const PatchSchema = z
  .object({
    action: z.enum(["enable", "disable", "rotate_secret", "update", "resend_failed"]),
    events: z.array(z.enum(EVENTS)).optional(),
    huntIds: z.array(z.string().uuid()).max(50).optional(),
    cooldownSeconds: z.number().int().min(CRON_PERIOD_SECONDS).max(86_400).optional(),
  })
  .strict();

type PatchRequest = z.infer<typeof PatchSchema>;

/**
 * What an action changes on the row, and what its answer adds to the channel: the new secret
 * once (`rotate_secret`), or how many rows went back in the queue (`resend_failed`).
 */
type ChannelChange = {
  data: Prisma.NotificationChannelUpdateInput;
  rotation?: { secret: string; previousSecretValidUntil: Date };
  resent?: number;
};

type Ctx = { params: { id: string } };

/**
 * PATCH /api/notify/channels/{id} — tenant `owner`/`admin` only.
 * `enable` re-activates a paused or disabled channel: its kept rows are replayed oldest first.
 * `rotate_secret` returns the new secret once. `resend_failed` puts the rows marked `failed` back
 * in the queue. Every action is an AuditLog row.
 */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  try {
    const authed = await requireTenantAdmin(req);
    if ("response" in authed) return authed.response;
    const { tenantId, userId } = authed;

    const parsed = PatchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return invalidRequest(parsed.error);
    const { action } = parsed.data;

    const channel = await prisma.notificationChannel.findFirst({ where: { id: params.id, tenantId } });
    if (!channel) return NextResponse.json({ error: "Channel not found" }, { status: 404 });

    // The change (including a resend's requeue) and its audit row commit together or not at all.
    return await prisma.$transaction(async (tx) => {
      const change = await channelChange(tx, channel, parsed.data, tenantId);
      if (change instanceof NextResponse) return change;

      const updated = await tx.notificationChannel.update({ where: { id: channel.id }, data: change.data });
      await recordAudit(tx, {
        tenantId,
        userId,
        action: `notify.channel.${action}`,
        resource: `notification_channels/${channel.id}`,
        // Never the secret or the URL path.
        details: { events: updated.events, huntIds: updated.huntIds, status: updated.status, ...resentCount(change) },
      });
      return NextResponse.json({ channel: channelView(updated), ...change.rotation, ...resentCount(change) });
    });
  } catch (error) {
    console.error("Update notification channel error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/** DELETE /api/notify/channels/{id} — tenant `owner`/`admin` only. Its outbox rows go with it. */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  try {
    const authed = await requireTenantAdmin(req);
    if ("response" in authed) return authed.response;
    const { tenantId, userId } = authed;

    const channel = await prisma.notificationChannel.findFirst({ where: { id: params.id, tenantId } });
    if (!channel) return NextResponse.json({ error: "Channel not found" }, { status: 404 });

    await prisma.$transaction(async (tx) => {
      await tx.notificationChannel.delete({ where: { id: channel.id } });
      await recordAudit(tx, {
        tenantId,
        userId,
        action: "notify.channel.delete",
        resource: `notification_channels/${channel.id}`,
        details: { host: channel.host },
      });
    });
    return NextResponse.json({ status: "deleted" });
  } catch (error) {
    console.error("Delete notification channel error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/** The change `request.action` makes to `channel`, or the refusal to make it. */
async function channelChange(
  tx: Prisma.TransactionClient,
  channel: NotificationChannel,
  request: PatchRequest,
  tenantId: string
): Promise<ChannelChange | NextResponse> {
  const now = new Date();
  switch (request.action) {
    case "resend_failed":
      // The console's "send again". A failed row that a later row of the same
      // subject has superseded stays as it is: a receiver would discard it by `seq` anyway.
      return { data: {}, resent: await resendFailed(tx, channel.id, now) };
    case "enable":
      return { data: enabledChannel(now) };
    case "disable":
      return { data: DISABLED_CHANNEL };
    case "rotate_secret":
      return secretRotation(channel, now);
    case "update":
      if (!(await ownsEveryHunt(tx, tenantId, request.huntIds ?? []))) {
        return NextResponse.json({ error: "Unknown hunt" }, { status: 400 });
      }
      return { data: updatedSubscription(request) };
  }
}

/** A new signing secret for `channel`, sealed; refused while no sealing key is configured. */
function secretRotation(channel: NotificationChannel, now: Date): ChannelChange | NextResponse {
  const secret = newSigningSecret();
  const sealed = sealSecret(secret, channel.id);
  if (!sealed) {
    return NextResponse.json({ error: "Notifications are not configured on this server" }, { status: 503 });
  }
  const data = rotatedSecret(channel, sealed, now);
  return { data, rotation: { secret, previousSecretValidUntil: data.prevSecretUntil } };
}

function resentCount({ resent }: ChannelChange): { resent?: number } {
  return resent === undefined ? {} : { resent };
}
