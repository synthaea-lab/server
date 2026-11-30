"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { isSignInRedirect, SESSION_ENDED_MESSAGE } from "@/lib/access/session-redirect";
import { Button, type ButtonVariant } from "@/components/ui/Button";

export function GenerateNarrativeButton({ caseId, label, variant = "secondary" }: { caseId: string; label: string; variant?: ButtonVariant }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    setPending(true);
    setError(null);
    try {
      const res = await fetch(`/api/cases/${caseId}/narrative/regenerate`, { method: "POST" });
      if (isSignInRedirect(res)) {
        setError(SESSION_ENDED_MESSAGE);
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(body.error || `Request failed with status ${res.status}`);
        return;
      }
      router.refresh();
    } catch {
      setError("The request did not reach the server");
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
