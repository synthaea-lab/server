import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { NoOrganization } from "@/components/NoOrganization";
import { channelView } from "@/lib/notify/channels";
import { currentKey } from "@/lib/notify/secret";
import { CHANNELS_PER_TENANT, failedCounts } from "@/lib/notify/outbox";
import NotificationChannelActions from "@/components/NotificationChannelActions";
import type { Tone } from "@/lib/ui/tone";
import { formatTime } from "@/lib/ui/time";
import { Badge } from "@/components/ui/Badge";
import { Callout } from "@/components/ui/Callout";
import { EmptyState, Footnote, PageHeader, Panel, Section } from "@/components/ui/Page";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Notifications" };

const CHANNEL_STATUS_TONE: Record<string, Tone> = {
  active: "success",
  paused: "warning",
  disabled: "neutral",
};

/** Rows that have waited this long without a first attempt mean the outbox is backed up. */
const BACKED_UP_AFTER_MS = 5 * 60 * 1000;

export default async function NotificationsPage() {
  const caller = await requireConsoleTenant({ withRole: true });
  if ("noOrganization" in caller) return <NoOrganization />;
  const { tenantId, isAdmin } = caller;

  const now = Date.now();
  const [channels, failed, waiting, stuck, hunts] = await Promise.all([
    prisma.notificationChannel.findMany({ where: { tenantId }, orderBy: { createdAt: "asc" } }),
    failedCounts(prisma, tenantId),
    prisma.notification.count({ where: { tenantId, deliveredAt: null, failedAt: null } }),
    prisma.notification.count({
      where: { tenantId, deliveredAt: null, failedAt: null, attempts: 0, createdAt: { lt: new Date(now - BACKED_UP_AFTER_MS) } },
    }),
    isAdmin ? prisma.hunt.findMany({ where: { tenantId }, select: { id: true, name: true }, orderBy: { name: "asc" } }) : [],
  ]);
  const configured = currentKey() !== null;

  return (
    <div>
      <PageHeader
        title="Notifications"
        description="Signed webhooks that tell a person when a host goes degraded or silent, recovers, or when a saved hunt has new matches. A message points to the console and carries no detection contents."
      />
      {waiting > 0 && (
        <div className="mb-6">
          <Callout tone={stuck > 0 ? "warning" : "neutral"} role="status">
            {waiting} notification{waiting === 1 ? "" : "s"} waiting to be sent
            {stuck > 0 ? `; ${stuck} not yet attempted for over 5 minutes, so the outbox is backed up.` : "."}
          </Callout>
        </div>
      )}

      <Section title="Webhooks" aside={<span className="text-xs text-fg-subtle">{channels.length} of {CHANNELS_PER_TENANT}</span>}>
        {channels.length === 0 ? (
          <EmptyState title="No webhook registered.">Add one to be told when a host stops reporting or a hunt finds something new.</EmptyState>
        ) : (
          <Table label="Webhooks">
            <THead>
              <Th>Receiver</Th>
              <Th>Status</Th>
              <Th>Events</Th>
              <Th>Last result</Th>
              {isAdmin && <Th>Actions</Th>}
            </THead>
            <TBody>
              {channels.map((c) => {
                const v = channelView(c);
                const { resendable: failedRows, superseded } = failed.get(c.id) ?? { resendable: 0, superseded: 0 };
                return (
                  <Tr key={c.id} className="align-top">
                    <Td mono className="text-fg">{v.host}</Td>
                    <Td className="max-w-xs">
                      <Badge tone={CHANNEL_STATUS_TONE[v.status] ?? "neutral"} dot>
                        {v.status}
                      </Badge>
                      {v.status === "paused" && (
                        <p className="mt-1.5 text-xs text-warning">
                          Paused after five failed deliveries. New messages are kept and sent, oldest first, when it is re-enabled.
                        </p>
                      )}
                      {failedRows > 0 && <p className="mt-1.5 text-xs text-fg-muted">{failedRows} failed</p>}
                      {superseded > 0 && (
                        <p className="mt-1.5 text-xs text-fg-subtle">
                          {superseded} failed, superseded by a later message of the same host (not sent again)
                        </p>
                      )}
                    </Td>
                    <Td className="text-xs">
                      {v.events.length ? (
                        <span className="flex flex-wrap gap-1">
                          {v.events.map((event) => (
                            <Badge key={event}>
                              <span className="font-mono">{event}</span>
                            </Badge>
                          ))}
                        </span>
                      ) : (
                        "none"
                      )}
                    </Td>
                    <Td className="text-xs">
                      {v.lastError ? (
                        <span className="text-danger">
                          {v.lastError}
                          {v.lastStatusCode ? ` (HTTP ${v.lastStatusCode})` : ""}
                        </span>
                      ) : v.lastDeliveredAt ? (
                        `delivered ${formatTime(v.lastDeliveredAt)}`
                      ) : (
                        "nothing sent yet"
                      )}
                    </Td>
                    {isAdmin && (
                      <Td>
                        <NotificationChannelActions mode="row" channelId={c.id} status={v.status} failedRows={failedRows} />
                      </Td>
                    )}
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        )}
        {!isAdmin && <Footnote>Only an organization owner or admin can change webhooks.</Footnote>}
      </Section>

      {isAdmin && (
        <Section title="Add a webhook" description="The receiver gets a signing secret, shown once, to check every message.">
          {!configured ? (
            <Callout tone="caution" role="status">
              Webhooks are not configured on this server (NOTIFY_SECRET_KEY is unset).
            </Callout>
          ) : channels.length >= CHANNELS_PER_TENANT ? (
            <Footnote>This organization has the maximum of {CHANNELS_PER_TENANT} webhooks.</Footnote>
          ) : (
            <NotificationChannelActions mode="create" hunts={hunts} />
          )}
        </Section>
      )}

      <Section title="How delivery works">
        <Panel className="p-4 text-sm leading-6 text-fg-muted">
          Delivery is at least once: a receiver should check the signature and de-duplicate on the event id. A host or a
          hunt sends at most one message per webhook per cooldown (30 minutes by default): a hunt that finds new matches on
          every run is not announced again until the cooldown has passed, and what it found meanwhile is not sent later.
        </Panel>
      </Section>
    </div>
  );
}
