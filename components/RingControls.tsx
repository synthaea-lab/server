"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { isSignInRedirect, SESSION_ENDED_MESSAGE } from "@/lib/access/session-redirect";
import { Button } from "@/components/ui/Button";
import { INPUT_CLASS } from "@/components/ui/Field";
import { availableActions, confirmation, confirmationMatches, type RingAction } from "@/lib/content/ring-actions";
import type { Ring, RolloutState } from "@/lib/content/rings";

type Props = { ring: Ring; rollout: RolloutState; servedVersion: number | null; hasEarlierRelease: boolean };

/**
 * Halt and roll back for one ring, for an owner or admin (the page does not render this for
 * anyone else; the routes refuse them anyway). Nothing happens on the first click: it opens the
 * confirmation, which says what the action does and does not do. A rollback also asks for the
 * ring's name. The page only calls `POST /api/content/halt` and `/rollback`.
 */
export default function RingControls({ ring, rollout, servedVersion, hasEarlierRelease }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState<RingAction | null>(null);
  const [reason, setReason] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [advice, setAdvice] = useState<string | null>(null);

  const actions = availableActions(rollout, hasEarlierRelease);
  // After a rollback no action is left, but the answer (and the corrective release number it
  // names) must stay on the page: hide the component only when there is nothing to show either.
  if (actions.length === 0 && message === null && advice === null) return null;

  const close = () => {
    setOpen(null);
    setReason("");
    setTyped("");
  };

  async function run(action: RingAction) {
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
        // Open here too: what was typed is kept for the retry after signing in again.
        setMessage(SESSION_ENDED_MESSAGE);
        return;
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        // The confirmation stays open on a failure, on purpose: the reason and the typed ring name
        // are kept so the operator can retry or cancel. Only a success closes it.
        setMessage(json.error ?? `Failed (${res.status})`);
        return;
      }
      setMessage(action === "halt" ? `${ring} halted.` : `${ring} rolled back.`);
      if (action === "rollback" && json.correctiveRelease?.note) setAdvice(json.correctiveRelease.note);
      close();
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  const plan = open ? confirmation(open, ring, servedVersion) : null;
  return (
    <div className="mt-4 space-y-2 border-t border-line pt-3">
      {open === null && (
        <div className="flex gap-2">
          {actions.includes("halt") && (
            <Button size="sm" onClick={() => setOpen("halt")}>
              Halt…
            </Button>
          )}
          {actions.includes("rollback") && (
            <Button size="sm" variant="danger" onClick={() => setOpen("rollback")}>
              Roll back…
            </Button>
          )}
        </div>
      )}
      {open !== null && plan && (
        <div role="alertdialog" aria-label={plan.title} className="space-y-2.5 rounded-md bg-warning/10 p-3 text-xs text-fg ring-1 ring-inset ring-warning/30">
          <p className="font-semibold">{plan.title}</p>
          <p className="leading-5 text-fg-muted">{plan.body}</p>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Reason (kept in the audit log, optional)"
            aria-label="Reason"
            maxLength={300}
            className={`${INPUT_CLASS} text-xs`}
          />
          {plan.mustType !== null && (
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={`Type ${plan.mustType} to confirm`}
              aria-label={`Type ${plan.mustType} to confirm`}
              className={`${INPUT_CLASS} font-mono text-xs`}
            />
          )}
          <div className="flex gap-2">
            <Button size="sm" variant="danger" disabled={busy || !confirmationMatches(typed, plan.mustType)} onClick={() => run(open)}>
              {plan.confirmLabel}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={close}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {message && <p role="status" className="text-xs text-fg-muted">{message}</p>}
      {advice && <p className="rounded-md bg-caution/10 p-2 text-xs text-caution ring-1 ring-inset ring-caution/25">{advice}</p>}
    </div>
  );
}
