import type { HuntChoice } from "@/lib/notify/notifications-view";
import { CHANNELS_PER_TENANT } from "@/lib/notify/outbox";
import { Callout } from "@/components/ui/Callout";
import { Footnote, Section } from "@/components/ui/Page";
import { CreateWebhookForm } from "@/components/notify/CreateWebhookForm";

type Props = { webhookCount: number; hunts: HuntChoice[]; secretKeyConfigured: boolean };

/** The admin's form to add a webhook, or why none can be added. */
export function AddWebhookSection({ webhookCount, hunts, secretKeyConfigured }: Props) {
  return (
    <Section title="Add a webhook" description="The receiver gets a signing secret, shown once, to check every message.">
      <AddWebhookBody webhookCount={webhookCount} hunts={hunts} secretKeyConfigured={secretKeyConfigured} />
    </Section>
  );
}

function AddWebhookBody({ webhookCount, hunts, secretKeyConfigured }: Props) {
  if (!secretKeyConfigured) {
    return (
      <Callout tone="caution" role="status">
        Webhooks are not configured on this server (NOTIFY_SECRET_KEY is unset).
      </Callout>
    );
  }
  if (webhookCount >= CHANNELS_PER_TENANT) {
    return <Footnote>This organization has the maximum of {CHANNELS_PER_TENANT} webhooks.</Footnote>;
  }
  return <CreateWebhookForm hunts={hunts} />;
}
