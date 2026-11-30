"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { isSignInRedirect, SESSION_ENDED_MESSAGE } from "@/lib/access/session-redirect";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { Check, CheckGroup, Field, INPUT_CLASS } from "@/components/ui/Field";
import { Panel } from "@/components/ui/Page";

type Props = {
  mode: "create" | "row";
  channelId?: string;
  status?: string;
  failedRows?: number;
  hunts?: { id: string; name: string }[];
};

const EVENT_LABELS: Record<string, string> = {
  "host.degraded": "Host degraded",
  "host.silent": "Host silent",
  "host.recovered": "Host recovered",
  "hunt.new_matches": "Hunt has new matches",
};

/** Admin controls of the notifications page. The API enforces the role: this only hides what would be refused. */
export default function NotificationChannelActions({ mode, channelId, status, failedRows = 0, hunts = [] }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(["host.degraded", "host.silent", "host.recovered"]);
  const [huntIds, setHuntIds] = useState<string[]>([]);

  async function call(path: string, method: string, body?: unknown) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(path, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (isSignInRedirect(res)) {
        setMessage(SESSION_ENDED_MESSAGE);
        return { ok: false, json: {} };
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) setMessage(json.error ?? `Failed (${res.status})`);
      return { ok: res.ok, json };
    } finally {
      setBusy(false);
    }
  }

  if (mode === "create") {
    const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
    return (
      <Panel className="p-5">
        <form
          className="space-y-5"
          aria-label="Add a webhook"
          onSubmit={async (e) => {
            e.preventDefault();
            const r = await call("/api/notify/channels", "POST", { url, events, huntIds });
            if (r.ok) {
              setSecret(r.json.secret);
              setUrl("");
              router.refresh();
            }
          }}
        >
          <Field label="Receiver URL" htmlFor="webhook-url" hint="HTTPS. The path is sealed at rest and never shown again; the list shows the host only.">
            <input
              id="webhook-url"
              type="url"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://receiver.example.com/hook"
              className={`${INPUT_CLASS} font-mono`}
            />
          </Field>
          <CheckGroup legend="Events">
            {Object.entries(EVENT_LABELS).map(([ev, label]) => (
              <Check key={ev} checked={events.includes(ev)} onChange={() => setEvents(toggle(events, ev))}>
                {label}
              </Check>
            ))}
          </CheckGroup>
          {events.includes("hunt.new_matches") && (
            <CheckGroup legend="Hunts this webhook receives">
              {hunts.length === 0 ? (
                <span className="text-fg-subtle">No saved hunt yet.</span>
              ) : (
                hunts.map((h) => (
                  <Check key={h.id} checked={huntIds.includes(h.id)} onChange={() => setHuntIds(toggle(huntIds, h.id))}>
                    {h.name}
                  </Check>
                ))
              )}
            </CheckGroup>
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

  const path = `/api/notify/channels/${channelId}`;
  const act = async (action: string) => {
    const r = await call(path, "PATCH", { action });
    if (r.ok) {
      if (r.json.secret) setSecret(r.json.secret);
      router.refresh();
    }
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="sm"
          disabled={busy}
          onClick={async () => {
            const r = await call(`${path}/test`, "POST");
            if (r.ok) setMessage(r.json.ok ? `Test sent (HTTP ${r.json.statusCode})` : `Test failed: ${r.json.errorClass}${r.json.statusCode ? ` (HTTP ${r.json.statusCode})` : ""}`);
          }}
        >
          Send test
        </Button>
        {status === "active" ? (
          <Button size="sm" disabled={busy} onClick={() => act("disable")}>Disable</Button>
        ) : (
          <Button size="sm" disabled={busy} onClick={() => act("enable")}>Re-enable</Button>
        )}
        {failedRows > 0 && (
          <Button size="sm" disabled={busy} onClick={() => act("resend_failed")}>
            Send {failedRows} failed again
          </Button>
        )}
        <Button size="sm" disabled={busy} onClick={() => act("rotate_secret")}>Rotate secret</Button>
        <Button
          size="sm"
          variant="danger"
          disabled={busy}
          onClick={async () => {
            if (!confirm("Delete this webhook and its queued notifications?")) return;
            const r = await call(path, "DELETE");
            if (r.ok) router.refresh();
          }}
        >
          Delete
        </Button>
      </div>
      {message && <p role="status" className="text-xs text-fg-muted">{message}</p>}
      {secret && <SecretNotice secret={secret} />}
    </div>
  );
}

function SecretNotice({ secret }: { secret: string }) {
  return (
    <Callout tone="caution" title="Signing secret, shown once" role="status">
      <code className="break-all font-mono text-xs">{secret}</code>
    </Callout>
  );
}
