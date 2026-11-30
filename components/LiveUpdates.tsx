"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

/** How often a live page asks whether anything changed. */
const POLL_MS = 4_000;

/**
 * Keeps the page it sits on live: polls the tenant's pulse while the tab is visible and re-renders
 * the page when the pulse moves, so a detection that arrives shows up in the diagrams and lists
 * without a reload. Pausing stops the polling; a failed poll is retried on the next tick.
 */
export function LiveUpdates() {
  const router = useRouter();
  const [live, setLive] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [, tick] = useState(0);
  const last = useRef<string | null>(null);

  useEffect(() => {
    if (!live) return;
    let stopped = false;
    const poll = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/console/pulse", { cache: "no-store" });
        if (!res.ok || stopped) return;
        const { pulse } = (await res.json()) as { pulse?: string };
        if (typeof pulse !== "string") return;
        if (last.current !== null && pulse !== last.current) {
          router.refresh();
          setUpdatedAt(Date.now());
        }
        last.current = pulse;
      } catch {
        // The next tick asks again: a live page must not break on one lost request.
      }
    };
    void poll();
    const timer = setInterval(() => {
      void poll();
      tick((n) => n + 1);
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [live, router]);

  const since = updatedAt === null ? null : Math.round((Date.now() - updatedAt) / 1000);
  return (
    <button
      type="button"
      onClick={() => setLive((current) => !current)}
      aria-pressed={live}
      className="inline-flex items-center gap-2 rounded-full border border-line px-2.5 py-1 text-xs text-fg-muted transition-colors hover:border-line-strong hover:text-fg"
      title={live ? "Updates as detections arrive. Click to pause." : "Paused. Click to follow live."}
    >
      <span className="relative flex h-2 w-2">
        {live && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-60" />}
        <span className={`relative inline-flex h-2 w-2 rounded-full ${live ? "bg-success" : "bg-fg-subtle"}`} />
      </span>
      {live ? (since === null ? "Live" : `Live · updated ${since} s ago`) : "Paused"}
    </button>
  );
}
