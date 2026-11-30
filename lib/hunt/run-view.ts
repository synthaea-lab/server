import type { EventRow } from "@/lib/hunt/events-search";
import { isEventQuery, parseSavedHuntQuery } from "@/lib/hunt/input";
import type { HuntRunSummary } from "@/lib/hunt/runs";
import type { RunLike } from "@/lib/hunt/view";

/** How the console shows a hunt's runs (#61): which run's numbers and events, and how a count reads. */

/** Whether a stored query searches the event archive. A query that no longer parses is shown as a detection hunt. */
export function isEventHunt(storedQuery: unknown): boolean {
  try {
    return isEventQuery(parseSavedHuntQuery(storedQuery));
  } catch {
    return false;
  }
}

/** A count with + is a floor: the run stopped counting at its limit. */
export function countFloorLabel(count: number, truncated: boolean): string {
  return `${count}${truncated ? "+" : ""}`;
}

/** A run's count, with * when the oldest days of the archive were not read. */
export function runCountLabel(count: number, run: { truncated: boolean; incomplete: boolean }): string {
  return `${countFloorLabel(count, run.truncated)}${run.incomplete ? " *" : ""}`;
}

/**
 * The run whose sampled events an event hunt's page shows: the latest finished run, and only when it
 * succeeded. A failed latest run shows nothing rather than an older run's events under a newer label;
 * a run still in progress is skipped, as it has sampled nothing yet.
 */
export function latestSampledRun<Run extends RunLike>(runs: Run[], eventHunt: boolean): Run | null {
  if (!eventHunt) return null;
  const latest = runs.find((run) => run.finishedAt);
  return latest && !latest.error ? latest : null;
}

/** The events a run sampled, as stored (the runner writes `EventRow`s); anything else reads as none. */
export function sampleEventRows(stored: unknown): EventRow[] {
  return Array.isArray(stored) ? stored : [];
}

/**
 * Whether the numbers shown come from an older run than the newest one (which is running or failed),
 * so the list says which run they are from.
 */
export function resultPredatesLatestRun({ latest, result }: HuntRunSummary): boolean {
  return result !== null && latest !== null && result.startedAt.getTime() !== latest.startedAt.getTime();
}
