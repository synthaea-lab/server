"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { isSignInRedirect, SESSION_ENDED_MESSAGE } from "@/lib/access/session-redirect";
import type { PublishThresholdOutcome } from "@/lib/content/ml-site-threshold-publish";

type Props = {
  modelFamily: string;
  modelVersion: string;
  hasActiveThreshold: boolean;
};

type RecalibrateResponse = { outcome?: PublishThresholdOutcome; error?: string };
type ResetResponse = { status?: string; deleted?: boolean; error?: string };

function formatRecalibrateMessage(outcome: PublishThresholdOutcome): string {
  if (outcome.status === "published") {
    return `Recalibrated to ${outcome.threshold.toFixed(4)} (${outcome.hostsCovered} hosts, ${outcome.processCount} processes).`;
  }
  return `Skipped: ${outcome.reason}`;
}

async function postMlAction<T extends { error?: string }>(
  endpoint: string,
  modelFamily: string,
  modelVersion: string
): Promise<{ ok: true; data: Partial<T> } | { ok: false; message: string }> {
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model_family: modelFamily, model_version: modelVersion }),
    });
    if (isSignInRedirect(res)) return { ok: false, message: SESSION_ENDED_MESSAGE };
    const json: Partial<T> = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, message: json.error ?? `Failed (${res.status})` };
    return { ok: true, data: json };
  } catch {
    return { ok: false, message: "Network error — please retry." };
  }
}

function ResetConfirmation({
  modelFamily,
  modelVersion,
  busy,
  onConfirm,
  onCancel,
}: {
  modelFamily: string;
  modelVersion: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="space-y-2 rounded-md border border-danger/30 bg-danger/5 p-2.5 text-xs">
      <p className="text-fg">
        Remove the stored site override for <span className="font-mono">{modelFamily}</span> v{modelVersion} and
        pause scheduled recalibration? Agents with hot-reset sync will revert to the shipped default on their
        next poll (every ~6h by default) and stay on default until you click Recalibrate now.
      </p>
      <div className="flex gap-2">
        <Button size="sm" variant="danger" disabled={busy} onClick={onConfirm}>
          {busy ? "Resetting…" : "Confirm reset"}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/**
 * Admin-only per-model calibration controls: trigger an on-demand recalibration
 * or reset the active site threshold override back to the shipped default.
 */
export function MlCalibrationControls({ modelFamily, modelVersion, hasActiveThreshold }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState<"recalibrate" | "reset" | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function onRecalibrate() {
    setBusy("recalibrate");
    setConfirmReset(false);
    setMessage(null);
    const res = await postMlAction<RecalibrateResponse>("/api/ml/observability/recalibrate", modelFamily, modelVersion);
    setBusy(null);
    if (!res.ok) return setMessage(res.message);
    if (res.data.outcome) {
      setMessage(formatRecalibrateMessage(res.data.outcome));
      if (res.data.outcome.status === "published") router.refresh();
    }
  }

  async function onConfirmReset() {
    setBusy("reset");
    setMessage(null);
    const res = await postMlAction<ResetResponse>("/api/ml/observability/reset", modelFamily, modelVersion);
    setBusy(null);
    if (!res.ok) return setMessage(res.message);
    setConfirmReset(false);
    setMessage(
      res.data.deleted
        ? "Site override cleared and scheduled recalibration paused until you click Recalibrate now. Agents will revert on their next poll (~6h by default)."
        : "Scheduled recalibration paused on shipped default until you click Recalibrate now."
    );
    router.refresh();
  }

  return (
    <div className="space-y-2 border-t border-line pt-3">
      {confirmReset ? (
        <ResetConfirmation
          modelFamily={modelFamily}
          modelVersion={modelVersion}
          busy={busy !== null}
          onConfirm={onConfirmReset}
          onCancel={() => setConfirmReset(false)}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy !== null} onClick={onRecalibrate}>
            {busy === "recalibrate" ? "Recalibrating…" : "Recalibrate now"}
          </Button>
          {hasActiveThreshold && (
            <Button size="sm" variant="danger" disabled={busy !== null} onClick={() => setConfirmReset(true)}>
              Reset to default…
            </Button>
          )}
        </div>
      )}
      {message && <p role="status" className="text-xs text-fg-muted">{message}</p>}
    </div>
  );
}
