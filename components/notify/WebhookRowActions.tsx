"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { SecretNotice } from "@/components/notify/SecretNotice";
import { useChannelRequest, type ChannelResponse } from "@/components/notify/useChannelRequest";

type ChannelAction = "disable" | "enable" | "resend_failed" | "rotate_secret";

type Props = { channelId: string; status: string; failedRows: number };

/** What a test delivery reached: the receiver's HTTP status, or why it was not reached. */
function testOutcome(answer: ChannelResponse): string {
  if (answer.ok) return `Test sent (HTTP ${answer.statusCode})`;
  return `Test failed: ${answer.errorClass}${answer.statusCode ? ` (HTTP ${answer.statusCode})` : ""}`;
}

/** The admin buttons of one webhook row. The API enforces the role: the page only hides them from others. */
export function WebhookRowActions({ channelId, status, failedRows }: Props) {
  const router = useRouter();
  const { busy, message, setMessage, send } = useChannelRequest();
  const [secret, setSecret] = useState<string | null>(null);
  const path = `/api/notify/channels/${channelId}`;

  async function sendTest() {
    const result = await send(`${path}/test`, "POST");
    if (result.ok) setMessage(testOutcome(result.json));
  }

  async function act(action: ChannelAction) {
    const result = await send(path, "PATCH", { action });
    if (!result.ok) return;
    if (result.json.secret) setSecret(result.json.secret);
    router.refresh();
  }

  async function remove() {
    if (!confirm("Delete this webhook and its queued notifications?")) return;
    const result = await send(path, "DELETE");
    if (result.ok) router.refresh();
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" disabled={busy} onClick={sendTest}>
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
        <Button size="sm" variant="danger" disabled={busy} onClick={remove}>
          Delete
        </Button>
      </div>
      {message && <p role="status" className="text-xs text-fg-muted">{message}</p>}
      {secret && <SecretNotice secret={secret} />}
    </div>
  );
}
