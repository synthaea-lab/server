import type { WebhookView } from "@/lib/notify/notifications-view";
import type { Tone } from "@/lib/ui/tone";
import { formatTime } from "@/lib/ui/time";
import { Badge } from "@/components/ui/Badge";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";
import { WebhookRowActions } from "@/components/notify/WebhookRowActions";
import { ownValue } from "@/lib/ui/own-value";

const CHANNEL_STATUS_TONE: Record<string, Tone> = {
  active: "success",
  paused: "warning",
  disabled: "neutral",
};

/** The registered webhooks; the actions column is an admin's only. */
export function WebhookTable({ webhooks, isAdmin }: { webhooks: WebhookView[]; isAdmin: boolean }) {
  return (
    <Table label="Webhooks">
      <THead>
        <Th>Receiver</Th>
        <Th>Status</Th>
        <Th>Events</Th>
        <Th>Last result</Th>
        {isAdmin && <Th>Actions</Th>}
      </THead>
      <TBody>
        {webhooks.map((webhook) => (
          <WebhookRow key={webhook.id} webhook={webhook} isAdmin={isAdmin} />
        ))}
      </TBody>
    </Table>
  );
}

function WebhookRow({ webhook, isAdmin }: { webhook: WebhookView; isAdmin: boolean }) {
  return (
    <Tr className="align-top">
      <Td mono className="text-fg">{webhook.host}</Td>
      <WebhookStatusCell webhook={webhook} />
      <Td className="text-xs">
        <EventBadges events={webhook.events} />
      </Td>
      <Td className="text-xs">
        <LastResult webhook={webhook} />
      </Td>
      {isAdmin && (
        <Td>
          <WebhookRowActions channelId={webhook.id} status={webhook.status} failedRows={webhook.failed.resendable} />
        </Td>
      )}
    </Tr>
  );
}

function WebhookStatusCell({ webhook }: { webhook: WebhookView }) {
  const { resendable, superseded } = webhook.failed;
  return (
    <Td className="max-w-xs">
      <Badge tone={ownValue(CHANNEL_STATUS_TONE, webhook.status) ?? "neutral"} dot>
        {webhook.status}
      </Badge>
      {webhook.status === "paused" && (
        <p className="mt-1.5 text-xs text-warning">
          Paused after five failed deliveries. New messages are kept and sent, oldest first, when it is re-enabled.
        </p>
      )}
      {resendable > 0 && <p className="mt-1.5 text-xs text-fg-muted">{resendable} failed</p>}
      {superseded > 0 && (
        <p className="mt-1.5 text-xs text-fg-subtle">
          {superseded} failed, superseded by a later message of the same host (not sent again)
        </p>
      )}
    </Td>
  );
}

function EventBadges({ events }: { events: string[] }) {
  if (events.length === 0) return <>none</>;
  return (
    <span className="flex flex-wrap gap-1">
      {events.map((event) => (
        <Badge key={event}>
          <span className="font-mono">{event}</span>
        </Badge>
      ))}
    </span>
  );
}

function LastResult({ webhook }: { webhook: WebhookView }) {
  if (webhook.lastError) {
    return (
      <span className="text-danger">
        {webhook.lastError}
        {webhook.lastStatusCode ? ` (HTTP ${webhook.lastStatusCode})` : ""}
      </span>
    );
  }
  if (webhook.lastDeliveredAt) return <>{`delivered ${formatTime(webhook.lastDeliveredAt)}`}</>;
  return <>nothing sent yet</>;
}
