"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { isSignInRedirect, SESSION_ENDED_MESSAGE } from "@/lib/access/session-redirect";
import { statusActions, type CaseStatusAction } from "@/lib/cases/status-actions";
import { Button } from "@/components/ui/Button";

/**
 * The verdicts an analyst can give a case from where it is: start investigating, resolve, mark a
 * false positive, or reopen. One click; the change is audited, and reopening undoes any of them.
 */
export function CaseStatusActions({ kind, id, status }: { kind: "case" | "fleet_case"; id: string; status: string }) {
  const router = useRouter();
  const [pending, setPending] = useState<CaseStatusAction["status"] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function apply(action: CaseStatusAction) {
    setPending(action.status);
    setProblem(null);
    try {
      const res = await fetch(`/api/${kind === "case" ? "cases" : "fleet-cases"}/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: action.status }),
      });
      if (isSignInRedirect(res)) {
        setProblem(SESSION_ENDED_MESSAGE);
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setProblem(body.error ?? `Request failed with status ${res.status}`);
        return;
      }
      router.refresh();
    } catch {
      setProblem("The request did not reach the server");
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex flex-wrap justify-end gap-1.5">
        {statusActions(status).map((action) => (
          <Button key={action.status} size="sm" variant={action.primary ? "primary" : "secondary"} disabled={pending !== null} onClick={() => apply(action)}>
            {pending === action.status ? "Saving…" : action.label}
          </Button>
        ))}
      </div>
      {problem && (
        <p role="alert" className="text-xs text-danger">
          {problem}
        </p>
      )}
    </div>
  );
}
