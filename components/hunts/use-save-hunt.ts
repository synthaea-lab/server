"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { huntFormToBody, saveResponseMessage, type HuntFormValues } from "@/lib/hunt/form";
import { isSignInRedirect, SESSION_ENDED_MESSAGE } from "@/lib/access/session-redirect";

const UNREACHABLE_MESSAGE = "The request did not reach the server";

/** What the server said to a save: the saved hunt's id (when it named one), or why it refused. */
type SaveOutcome = { ok: true; savedId: string | undefined } | { ok: false; error: string };

/** Sends the hunt to create (`huntId` absent) or change; throws when the request does not reach the server. */
async function sendHunt(huntId: string | undefined, body: unknown): Promise<SaveOutcome> {
  const response = await fetch(huntId ? `/api/hunts/${huntId}` : "/api/hunts", {
    method: huntId ? "PATCH" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (isSignInRedirect(response)) return { ok: false, error: SESSION_ENDED_MESSAGE };
  const answer: unknown = await response.json().catch(() => ({}));
  if (!response.ok) return { ok: false, error: saveResponseMessage(response.status, answer) };
  return { ok: true, savedId: (answer as { hunt?: { id?: string } }).hunt?.id ?? huntId };
}

/**
 * Saves the hunt form: validates it, sends it, and on success opens the saved hunt (or the list
 * when the server named none). `error` is the reason the last save did not go through.
 */
export function useSaveHunt(huntId: string | undefined) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(values: HuntFormValues) {
    setError(null);
    const request = huntFormToBody(values);
    if (!request.ok) {
      setError(request.error);
      return;
    }
    setPending(true);
    try {
      const outcome = await sendHunt(huntId, request.body);
      if (!outcome.ok) {
        setError(outcome.error);
        return;
      }
      router.push(outcome.savedId ? `/console/hunts/${outcome.savedId}` : "/console/hunts");
      router.refresh();
    } catch {
      setError(UNREACHABLE_MESSAGE);
    } finally {
      setPending(false);
    }
  }

  return { save, pending, error };
}
