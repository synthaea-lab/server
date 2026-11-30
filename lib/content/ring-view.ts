import type { Tone } from "@/lib/ui/tone";
import type { RingStatus, RolloutState } from "@/lib/content/rings";

/** What the console shows of a ring's content rollout. Pure, and safe in a client bundle. */
export const ROLLOUT_LABEL: Record<RolloutState, string> = {
  serving: "Serving",
  halted: "Halted",
  rolled_back: "Rolled back",
  no_release: "No release",
};

export const ROLLOUT_TONE: Record<RolloutState, Tone> = {
  serving: "success",
  halted: "danger",
  rolled_back: "warning",
  no_release: "neutral",
};

/** One line on what a ring's agents are offered: "v12, released …", or what a halt left them. */
export function rolloutSummary(ring: Pick<RingStatus, "rollout" | "latestVersion" | "servedVersion" | "latestReleasedAt">, formatTime: (date: Date) => string): string {
  if (ring.latestVersion === null) return "No content released";
  if (ring.rollout === "halted" || ring.rollout === "rolled_back") {
    const offered = ring.servedVersion === null ? "nothing" : `v${ring.servedVersion}`;
    return `v${ring.latestVersion} ${ring.rollout === "halted" ? "halted" : "rolled back"}; agents are offered ${offered}`;
  }
  const released = ring.latestReleasedAt ? `, released ${formatTime(new Date(ring.latestReleasedAt))}` : "";
  return `v${ring.latestVersion}${released}`;
}
