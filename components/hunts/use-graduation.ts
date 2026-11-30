"use client";

import { useState } from "react";
import {
  graduationBody,
  graduationResult,
  IOC_GRADUATION_BODY,
  type GraduationForm,
  type GraduationResult,
} from "@/lib/hunt/view";
import { isSignInRedirect, SESSION_ENDED_MESSAGE } from "@/lib/access/session-redirect";

/** The two drafts a hunt graduates into. */
export type DraftKind = "sigma" | "ioc";

function failure(message: string): GraduationResult {
  return { ok: false, message, problems: [] };
}

/** Asks for the hunt's draft; throws when the request does not reach the server. */
async function requestDraft(huntId: string, body: Record<string, unknown>): Promise<GraduationResult> {
  const response = await fetch(`/api/hunts/${huntId}/graduate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (isSignInRedirect(response)) return failure(SESSION_ENDED_MESSAGE);
  return graduationResult(response.status, await response.json().catch(() => null));
}

/**
 * Drafts a Sigma rule (from the form's platform and benign lookalike) or an IOC set (which takes
 * no input) from the hunt's newest finished run. `result` is the last draft, or why there is none.
 */
export function useGraduation(huntId: string) {
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<GraduationResult | null>(null);

  async function draft(kind: DraftKind, form: GraduationForm) {
    setResult(null);
    const request = kind === "ioc" ? { ok: true as const, body: IOC_GRADUATION_BODY } : graduationBody(form);
    if (!request.ok) {
      setResult(failure(request.message));
      return;
    }
    setPending(true);
    try {
      setResult(await requestDraft(huntId, request.body));
    } catch {
      setResult(failure("The request did not reach the server"));
    } finally {
      setPending(false);
    }
  }

  return { draft, pending, result };
}
