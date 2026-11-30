"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { runResponseMessage, runSummary } from "@/lib/hunt/view";
import { isSignInRedirect, SESSION_ENDED_MESSAGE } from "@/lib/access/session-redirect";
import { Button } from "@/components/ui/Button";

export function RunHuntButton({ huntId }: { huntId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  async function handleClick() {
    setPending(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/hunts/${huntId}/run`, { method: "POST" });
      if (isSignInRedirect(res)) {
        setMessage({ text: SESSION_ENDED_MESSAGE, ok: false });
        return;
      }
      const body = await res.json().catch(() => ({}));
      const problem = runResponseMessage(res.status, body);
      setMessage(problem ? { text: problem, ok: false } : { text: runSummary(body), ok: true });
      router.refresh();
    } catch {
      setMessage({ text: "The request did not reach the server", ok: false });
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
