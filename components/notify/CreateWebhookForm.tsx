"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { Check, CheckGroup, Field, INPUT_CLASS } from "@/components/ui/Field";
import { Panel } from "@/components/ui/Page";
import { SecretNotice } from "@/components/notify/SecretNotice";
import { useChannelRequest } from "@/components/notify/useChannelRequest";

type HuntChoice = { id: string; name: string };

const EVENT_LABELS: Record<string, string> = {
  "host.degraded": "Host degraded",
  "host.silent": "Host silent",
  "host.recovered": "Host recovered",
  "hunt.new_matches": "Hunt has new matches",
};

const DEFAULT_EVENTS = ["host.degraded", "host.silent", "host.recovered"];

const toggled = (list: string[], value: string) => (list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);

/** The admin form that registers a webhook. The API enforces the role: the page only hides it from others. */
export function CreateWebhookForm({ hunts }: { hunts: HuntChoice[] }) {
  const router = useRouter();
  const { busy, message, send } = useChannelRequest();
  const [secret, setSecret] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(DEFAULT_EVENTS);
  const [huntIds, setHuntIds] = useState<string[]>([]);

  async function register(e: FormEvent) {
    e.preventDefault();
    const result = await send("/api/notify/channels", "POST", { url, events, huntIds });
    if (!result.ok) return;
    setSecret(result.json.secret ?? null);
    setUrl("");
    router.refresh();
  }

  return (
    <Panel className="p-5">
      <form className="space-y-5" aria-label="Add a webhook" onSubmit={register}>
        <ReceiverUrlField url={url} onChange={setUrl} />
        <EventChecks events={events} onToggle={(event) => setEvents(toggled(events, event))} />
        {events.includes("hunt.new_matches") && (
          <HuntChecks hunts={hunts} huntIds={huntIds} onToggle={(id) => setHuntIds(toggled(huntIds, id))} />
        )}
        {message && (
          <Callout tone="danger" role="alert">
            {message}
          </Callout>
        )}
        {secret && <SecretNotice secret={secret} />}
        <div className="flex justify-end border-t border-line pt-4">
          <Button type="submit" variant="primary" disabled={busy}>
            Add webhook
          </Button>
        </div>
      </form>
    </Panel>
  );
}

function ReceiverUrlField({ url, onChange }: { url: string; onChange: (url: string) => void }) {
  return (
    <Field label="Receiver URL" htmlFor="webhook-url" hint="HTTPS. The path is sealed at rest and never shown again; the list shows the host only.">
      <input
        id="webhook-url"
        type="url"
        required
        value={url}
        onChange={(e) => onChange(e.target.value)}
        placeholder="https://receiver.example.com/hook"
        className={`${INPUT_CLASS} font-mono`}
      />
    </Field>
  );
}

function EventChecks({ events, onToggle }: { events: string[]; onToggle: (event: string) => void }) {
  return (
    <CheckGroup legend="Events">
      {Object.entries(EVENT_LABELS).map(([event, label]) => (
        <Check key={event} checked={events.includes(event)} onChange={() => onToggle(event)}>
          {label}
        </Check>
      ))}
    </CheckGroup>
  );
}

function HuntChecks({ hunts, huntIds, onToggle }: { hunts: HuntChoice[]; huntIds: string[]; onToggle: (id: string) => void }) {
  return (
    <CheckGroup legend="Hunts this webhook receives">
      {hunts.length === 0 ? (
        <span className="text-fg-subtle">No saved hunt yet.</span>
      ) : (
        hunts.map((hunt) => (
          <Check key={hunt.id} checked={huntIds.includes(hunt.id)} onChange={() => onToggle(hunt.id)}>
            {hunt.name}
          </Check>
        ))
      )}
    </CheckGroup>
  );
}
