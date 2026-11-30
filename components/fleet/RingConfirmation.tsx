"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { INPUT_CLASS } from "@/components/ui/Field";
import { confirmation, confirmationMatches } from "@/lib/content/ring-actions";

type ConfirmationPlan = ReturnType<typeof confirmation>;

type Props = {
  plan: ConfirmationPlan;
  busy: boolean;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
};

/**
 * What a halt or a rollback does and does not do, an optional reason, and the ring's name to type
 * when the action cannot be undone from the console. What was typed lives as long as the panel
 * is open: a failure or an ended session keeps it for the retry, closing the panel clears it.
 */
export function RingConfirmation({ plan, busy, onConfirm, onCancel }: Props) {
  const [reason, setReason] = useState("");
  const [typed, setTyped] = useState("");
  return (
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
        <Button size="sm" variant="danger" disabled={busy || !confirmationMatches(typed, plan.mustType)} onClick={() => onConfirm(reason)}>
          {plan.confirmLabel}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
