/**
 * How the console writes a moment. Pure, and safe in a client bundle. A fixed zone (UTC) and a
 * fixed format, so a page reads the same wherever it is opened and an analyst can paste a time
 * from it into a query or a report; the age next to it is for reading at a glance.
 */

/** "2026-10-15 14:03 UTC". */
export function formatTime(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** "just now", "4 min ago", "3 h ago", "12 d ago"; a moment ahead of `now` (clock skew) is "just now". */
export function formatAge(date: Date, now: Date): string {
  const ms = now.getTime() - date.getTime();
  if (ms < MINUTE_MS) return "just now";
  if (ms < HOUR_MS) return `${Math.floor(ms / MINUTE_MS)} min ago`;
  if (ms < DAY_MS) return `${Math.floor(ms / HOUR_MS)} h ago`;
  return `${Math.floor(ms / DAY_MS)} d ago`;
}
