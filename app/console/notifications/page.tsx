import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { NoOrganization } from "@/components/NoOrganization";
import { CHANNELS_PER_TENANT } from "@/lib/notify/outbox";
import { loadNotificationsView, type NotificationsView } from "@/lib/notify/notifications-view";
import { AddWebhookSection } from "@/components/notify/AddWebhookSection";
import { OutboxBacklogNotice } from "@/components/notify/OutboxBacklogNotice";
import { WebhookTable } from "@/components/notify/WebhookTable";
import { EmptyState, Footnote, PageHeader, Panel, Section } from "@/components/ui/Page";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Notifications" };

export default async function NotificationsPage() {
  const caller = await requireConsoleTenant({ withRole: true });
  if ("noOrganization" in caller) return <NoOrganization />;
  const { tenantId, isAdmin } = caller;
  const view = await loadNotificationsView(prisma, tenantId, isAdmin, new Date());
  return <Notifications view={view} isAdmin={isAdmin} />;
}

function Notifications({ view, isAdmin }: { view: NotificationsView; isAdmin: boolean }) {
  return (
    <div>
      <PageHeader
        title="Notifications"
        description="Signed webhooks that tell a person when a host goes degraded or silent, recovers, or when a saved hunt has new matches. A message points to the console and carries no detection contents."
      />
      <OutboxBacklogNotice backlog={view.backlog} />
      <WebhooksSection view={view} isAdmin={isAdmin} />
      {isAdmin && (
        <AddWebhookSection webhookCount={view.webhooks.length} hunts={view.hunts} secretKeyConfigured={view.secretKeyConfigured} />
      )}
      <DeliveryExplanation />
    </div>
  );
}

function WebhooksSection({ view, isAdmin }: { view: NotificationsView; isAdmin: boolean }) {
  const { webhooks } = view;
  return (
    <Section title="Webhooks" aside={<span className="text-xs text-fg-subtle">{webhooks.length} of {CHANNELS_PER_TENANT}</span>}>
      {webhooks.length === 0 ? (
        <EmptyState title="No webhook registered.">Add one to be told when a host stops reporting or a hunt finds something new.</EmptyState>
      ) : (
        <WebhookTable webhooks={webhooks} isAdmin={isAdmin} />
      )}
      {!isAdmin && <Footnote>Only an organization owner or admin can change webhooks.</Footnote>}
    </Section>
  );
}

function DeliveryExplanation() {
  return (
    <Section title="How delivery works">
      <Panel className="p-4 text-sm leading-6 text-fg-muted">
        Delivery is at least once: a receiver should check the signature and de-duplicate on the event id. A host or a
        hunt sends at most one message per webhook per cooldown (30 minutes by default): a hunt that finds new matches on
        every run is not announced again until the cooldown has passed, and what it found meanwhile is not sent later.
      </Panel>
    </Section>
  );
}
