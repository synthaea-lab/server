import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireTenantAdmin, requireTenantMember } from "@/lib/access/admin-auth";
import { recordAudit } from "@/lib/audit";
import { invalidRequest } from "@/lib/http/handler";
import { EVENTS, CHANNELS_PER_TENANT, CRON_PERIOD_SECONDS } from "@/lib/notify/outbox";
import { guardOptionsFromEnv, NotifyBlockedError, resolvePublicTarget } from "@/lib/notify/guard";
import { currentKey, sealSecret, sealUrl } from "@/lib/notify/secret";
import { channelView, newSigningSecret } from "@/lib/notify/channels";
import { createChannelUnderCap, ownsEveryHunt } from "@/lib/notify/channel-store";

const CreateSchema = z.object({
  url: z.string().url().max(2048),
  events: z.array(z.enum(EVENTS)).max(EVENTS.length).default([...EVENTS].filter((e) => e !== "hunt.new_matches")),
  huntIds: z.array(z.string().uuid()).max(50).default([]),
  cooldownSeconds: z.number().int().min(CRON_PERIOD_SECONDS).max(86_400).optional(),
});

type CreateRequest = z.infer<typeof CreateSchema>;

/**
 * GET /api/notify/channels — any signed-in member: which channels exist and whether they
 * work (host only, no secret). The notification design.
 */
export async function GET(req: NextRequest) {
  try {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { tenantId } = authed;
    const channels = await prisma.notificationChannel.findMany({
      where: { tenantId },
      orderBy: { createdAt: "asc" },
    });
    const backlog = await prisma.notification.count({
      where: { tenantId, deliveredAt: null, failedAt: null },
    });
    return NextResponse.json({ channels: channels.map(channelView), backlog });
  } catch (error) {
    console.error("List notification channels error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * POST /api/notify/channels — tenant `owner`/`admin` only. Registers a signed webhook.
 * The signing secret is in the response once and is stored sealed.
 * Body: { url, events?, huntIds?, cooldownSeconds? }
 */
export async function POST(req: NextRequest) {
  try {
    const authed = await requireTenantAdmin(req);
    if ("response" in authed) return authed.response;
    const { tenantId, userId } = authed;

    // An unset key disables channel creation rather than storing the secret in clear.
    if (!currentKey()) return notConfigured();

    const parsed = CreateSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return invalidRequest(parsed.error);
    const request = parsed.data;

    if (!(await isUsableTarget(request.url, tenantId))) {
      // Coarse on purpose: the finer reason is not a port-scan oracle.
      return NextResponse.json({ error: "This URL cannot be used as a notification target" }, { status: 400 });
    }
    if (!(await ownsEveryHunt(prisma, tenantId, request.huntIds))) {
      return NextResponse.json({ error: "Unknown hunt" }, { status: 400 });
    }
    return await createChannel({ tenantId, userId }, request);
  } catch (error) {
    console.error("Create notification channel error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

function notConfigured(): NextResponse {
  return NextResponse.json({ error: "Notifications are not configured on this server" }, { status: 503 });
}

/** Whether `url` resolves to a public HTTPS target the guard lets a channel post to. */
async function isUsableTarget(url: string, tenantId: string): Promise<boolean> {
  try {
    await resolvePublicTarget(url, { ...guardOptionsFromEnv(), tenantId });
    return true;
  } catch (error) {
    if (error instanceof NotifyBlockedError) return false;
    throw error;
  }
}

/** Seals the new channel's secret and URL, writes it under the per-tenant cap, and audits it. */
async function createChannel(
  caller: { tenantId: string; userId: string },
  { url, events, huntIds, cooldownSeconds }: CreateRequest
): Promise<NextResponse> {
  const id = randomUUID();
  const secret = newSigningSecret();
  const sealedSecret = sealSecret(secret, id);
  const sealedUrl = sealUrl(url, id);
  if (!sealedSecret || !sealedUrl) return notConfigured();
  const host = new URL(url).host;

  const created = await prisma.$transaction(async (tx) => {
    const creation = await createChannelUnderCap(tx, {
      id,
      tenantId: caller.tenantId,
      host,
      urlKeyId: sealedUrl.keyId,
      urlSealed: sealedUrl.sealed,
      secretKeyId: sealedSecret.keyId,
      secretSealed: sealedSecret.sealed,
      events,
      huntIds,
      ...(cooldownSeconds ? { cooldownSeconds } : {}),
      createdBy: caller.userId,
    });
    if (creation.outcome === "created") {
      await recordAudit(tx, {
        ...caller,
        action: "notify.channel.create",
        resource: `notification_channels/${id}`,
        details: { host, events, huntIds },
      });
    }
    return creation;
  });
  if (created.outcome === "capReached") {
    return NextResponse.json({ error: `At most ${CHANNELS_PER_TENANT} channels per tenant` }, { status: 409 });
  }
  return NextResponse.json({ channel: channelView(created.channel), secret }, { status: 201 });
}
