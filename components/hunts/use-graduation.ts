"use client";

import { useState } from "react";
import {
  graduationBody,
  graduationResult,
  IOC_GRADUATION_BODY,
  type GraduationForm,
  type GraduationResult,
} from "@/lib/hunt/view";
import { callApi } from "@/lib/client/api-call";

/** The two drafts a hunt graduates into. */
export type DraftKind = "sigma" | "ioc";

function failure(message: string): GraduationResult {
  return { ok: false, message, problems: [] };
}

/** Asks for the hunt's draft; a request that does not reach the server, or an ended session, is its own failure. */
async function requestDraft(huntId: string, body: Record<string, unknown>): Promise<GraduationResult> {
  const outcome = await callApi(`/api/hunts/${huntId}/graduate`, { method: "POST", body });
  if (outcome.kind === "no-answer") return failure(outcome.message);
  return graduationResult(outcome.status, outcome.body);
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
    } finally {
      setPending(false);
    }
  }

  return { draft, pending, result };
}
