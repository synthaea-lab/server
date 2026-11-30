"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { deleteConfirmation, deleteResponseMessage } from "@/lib/hunt/view";
import { callApi } from "@/lib/client/api-call";
import { Button } from "@/components/ui/Button";

/** Deletes a saved hunt and its run history after a confirmation (#61), then refreshes the list. */
export function DeleteHuntButton({ huntId, name }: { huntId: string; name: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function handleClick() {
    if (!window.confirm(deleteConfirmation(name))) return;
    setPending(true);
    setProblem(null);
    try {
      const outcome = await callApi(`/api/hunts/${huntId}`, { method: "DELETE" });
      if (outcome.kind === "no-answer") {
        setProblem(outcome.message);
        return;
      }
      const message = deleteResponseMessage(outcome.status, outcome.body);
      if (message) setProblem(message);
      else router.refresh();
    } finally {
      setPending(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      {problem && (
        <span role="alert" className="text-xs text-danger">
          {problem}
        </span>
      )}
      <Button size="sm" variant="ghost" onClick={handleClick} disabled={pending} aria-label={`Delete ${name}`} className="hover:text-danger">
        {pending ? "Deleting…" : "Delete"}
      </Button>
    </span>
  );
}
