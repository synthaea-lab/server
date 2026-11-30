"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { RingConfirmation } from "@/components/fleet/RingConfirmation";
import { useRingAction } from "@/components/fleet/useRingAction";
import { availableActions, confirmation, type RingAction } from "@/lib/content/ring-actions";
import type { Ring, RolloutState } from "@/lib/content/rings";

type Props = { ring: Ring; rollout: RolloutState; servedVersion: number | null; hasEarlierRelease: boolean };

/**
 * Halt and roll back for one ring, for an owner or admin (the page does not render this for
 * anyone else; the routes refuse them anyway). Nothing happens on the first click: it opens the
 * confirmation, which says what the action does and does not do. A rollback also asks for the
 * ring's name. The page only calls `POST /api/content/halt` and `/rollback`.
 */
export default function RingControls({ ring, rollout, servedVersion, hasEarlierRelease }: Props) {
  const [open, setOpen] = useState<RingAction | null>(null);
  const { busy, message, advice, run } = useRingAction(ring);

  const actions = availableActions(rollout, hasEarlierRelease);
  // After a rollback no action is left, but the answer (and the corrective release number it
  // names) must stay on the page: hide the component only when there is nothing to show either.
  if (actions.length === 0 && message === null && advice === null) return null;

  async function confirmAction(action: RingAction, reason: string) {
    // The confirmation stays open on a failure, on purpose: the reason and the typed ring name
    // are kept so the operator can retry or cancel. Only a success closes it.
    if (await run(action, reason)) setOpen(null);
  }

  return (
    <div className="mt-4 space-y-2 border-t border-line pt-3">
      {open === null ? (
        <ActionButtons actions={actions} onChoose={setOpen} />
      ) : (
        <RingConfirmation
          plan={confirmation(open, ring, servedVersion)}
          busy={busy}
          onConfirm={(reason) => confirmAction(open, reason)}
          onCancel={() => setOpen(null)}
        />
      )}
      {message && <p role="status" className="text-xs text-fg-muted">{message}</p>}
      {advice && <p className="rounded-md bg-caution/10 p-2 text-xs text-caution ring-1 ring-inset ring-caution/25">{advice}</p>}
    </div>
  );
}

function ActionButtons({ actions, onChoose }: { actions: RingAction[]; onChoose: (action: RingAction) => void }) {
  return (
    <div className="flex gap-2">
      {actions.includes("halt") && (
        <Button size="sm" onClick={() => onChoose("halt")}>
          Halt…
        </Button>
      )}
      {actions.includes("rollback") && (
        <Button size="sm" variant="danger" onClick={() => onChoose("rollback")}>
          Roll back…
        </Button>
      )}
    </div>
  );
}
