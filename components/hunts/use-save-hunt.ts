"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { huntFormToBody, saveResponseMessage, type HuntFormValues } from "@/lib/hunt/form";
import { callApi } from "@/lib/client/api-call";

/** What the server said to a save: the saved hunt's id (when it named one), or why it refused. */
type SaveOutcome = { ok: true; savedId: string | undefined } | { ok: false; error: string };

/** Sends the hunt to create (`huntId` absent) or change. */
async function sendHunt(huntId: string | undefined, body: unknown): Promise<SaveOutcome> {
  const outcome = await callApi<{ hunt?: { id?: string } }>(huntId ? `/api/hunts/${huntId}` : "/api/hunts", {
    method: huntId ? "PATCH" : "POST",
    body,
  });
  if (outcome.kind === "no-answer") return { ok: false, error: outcome.message };
  if (!outcome.ok) return { ok: false, error: saveResponseMessage(outcome.status, outcome.body) };
  return { ok: true, savedId: outcome.body.hunt?.id ?? huntId };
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
    } finally {
      setPending(false);
    }
  }

  return { save, pending, error };
}
