"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { callApi } from "@/lib/client/api-call";
import { Button, type ButtonVariant } from "@/components/ui/Button";

export function GenerateNarrativeButton({ caseId, label, variant = "secondary" }: { caseId: string; label: string; variant?: ButtonVariant }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    setPending(true);
    setError(null);
    try {
      const outcome = await callApi<{ error?: string }>(`/api/cases/${caseId}/narrative/regenerate`, { method: "POST" });
      if (outcome.kind === "no-answer") {
        setError(outcome.message);
        return;
      }
      if (!outcome.ok) {
        setError(outcome.body.error || `Request failed with status ${outcome.status}`);
        return;
      }
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button size="sm" variant={variant} onClick={handleClick} disabled={pending}>
        {pending ? "Generating…" : label}
      </Button>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
