"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { runResponseMessage, runSummary } from "@/lib/hunt/view";
import { callApi } from "@/lib/client/api-call";
import { Button } from "@/components/ui/Button";

export function RunHuntButton({ huntId }: { huntId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  async function handleClick() {
    setPending(true);
    setMessage(null);
    try {
      const outcome = await callApi(`/api/hunts/${huntId}/run`, { method: "POST" });
      if (outcome.kind === "no-answer") {
        setMessage({ text: outcome.message, ok: false });
        return;
      }
      const problem = runResponseMessage(outcome.status, outcome.body);
      setMessage(problem ? { text: problem, ok: false } : { text: runSummary(outcome.body), ok: true });
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1.5">
      <Button variant="primary" onClick={handleClick} disabled={pending}>
        {pending ? "Running…" : "Run now"}
      </Button>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={`max-w-xs text-right text-xs ${message.ok ? "text-success" : "text-danger"}`}>
          {message.text}
        </p>
      )}
    </div>
  );
}
