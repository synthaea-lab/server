"use client";

import { useState } from "react";
import { isSignInRedirect, SESSION_ENDED_MESSAGE } from "@/lib/access/session-redirect";

/** The fields the webhook routes answer with; each route fills only its own. */
export type ChannelResponse = {
  error?: string;
  secret?: string;
  ok?: boolean;
  statusCode?: number;
  errorClass?: string;
};

export type ChannelRequestResult = { ok: boolean; json: ChannelResponse };

type HttpMethod = "POST" | "PATCH" | "DELETE";

/**
 * One request to a webhook route at a time. `busy` disables the buttons while it runs; a refusal,
 * or an ended session, is left in `message` for the caller to show.
 */
export function useChannelRequest() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function send(path: string, method: HttpMethod, body?: unknown): Promise<ChannelRequestResult> {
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
      const json: ChannelResponse = await res.json().catch(() => ({}));
      if (!res.ok) setMessage(json.error ?? `Failed (${res.status})`);
      return { ok: res.ok, json };
    } finally {
      setBusy(false);
    }
  }

  return { busy, message, setMessage, send };
}
