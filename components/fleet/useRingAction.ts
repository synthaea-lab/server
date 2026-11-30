"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { isSignInRedirect, SESSION_ENDED_MESSAGE } from "@/lib/access/session-redirect";
import type { RingAction } from "@/lib/content/ring-actions";
import type { Ring } from "@/lib/content/rings";

type RingActionResponse = { error?: string; correctiveRelease?: { note?: string } };

const DONE_MESSAGE: Record<RingAction, (ring: Ring) => string> = {
  halt: (ring) => `${ring} halted.`,
  rollback: (ring) => `${ring} rolled back.`,
};

/**
 * `POST /api/content/halt` or `/rollback` for one ring. `run` answers whether the action took
 * effect: the caller keeps its confirmation open otherwise. `advice` is the corrective release
 * note a rollback answers with.
 */
export function useRingAction(ring: Ring) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [advice, setAdvice] = useState<string | null>(null);

  async function run(action: RingAction, reason: string): Promise<boolean> {
    setBusy(true);
    setMessage(null);
    setAdvice(null);
    try {
      const res = await fetch(`/api/content/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ring, ...(reason.trim() ? { reason: reason.trim() } : {}) }),
      });
      if (isSignInRedirect(res)) {
        setMessage(SESSION_ENDED_MESSAGE);
        return false;
      }
      const json: RingActionResponse = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage(json.error ?? `Failed (${res.status})`);
        return false;
      }
      setMessage(DONE_MESSAGE[action](ring));
      if (action === "rollback" && json.correctiveRelease?.note) setAdvice(json.correctiveRelease.note);
      router.refresh();
      return true;
    } finally {
      setBusy(false);
    }
  }

  return { busy, message, advice, run };
}
