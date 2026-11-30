import { HUNT_TRANSACTION_TIMEOUT_MS, HuntValidationError } from "@/lib/hunt/hunt";
import type { EventQuery } from "@/lib/hunt/events";
import { isEventQuery, parseSavedHuntQuery } from "@/lib/hunt/input";
import type { Tone } from "@/lib/ui/tone";

/**
 * What the console shows of a saved hunt (#61). Pure functions over what the database
 * holds, so the pages stay thin and the wording is tested without rendering anything.
 */

/**
 * A run whose row says it has not finished is "running" for this long after it started,
 * and "interrupted" after: the server that started it died, and nothing will finish it.
 * `startedAt` is taken before the lock transaction (it waits up to its `maxWait`, then runs
 * within its timeout) and the search has its own transaction: three transaction timeouts in
 * the worst case, plus a margin, derived from the constants so that changing one moves this.
 */
export const RUNNING_GRACE_MS = 3 * HUNT_TRANSACTION_TIMEOUT_MS + 5_000;

function describeEventQuery(query: EventQuery): string {
  const parts = ["events", `last ${query.lastDays} d`];
  if (query.types?.length) parts.push(query.types.join(", "));
  for (const [name, value] of Object.entries(query.where ?? {})) parts.push(`${name}=${value}`);
  return parts.join(" · ");
}

/**
 * The query in one line: "last 7 days · T1059, T1003 · high, critical · 2 hosts · text “mimikatz”", or for a
 * hunt over the event archive "events · last 7 d · exec, dns_query · imagePath=/usr/bin/curl".
 */
export function describeQuery(query: unknown): string {
  let parsed;
  try {
    parsed = parseSavedHuntQuery(query);
  } catch (error) {
    if (error instanceof HuntValidationError) return "stored query no longer valid";
    throw error;
  }
  if (isEventQuery(parsed)) return describeEventQuery(parsed);
  const parts = [parsed.lastHours % 24 === 0 ? `last ${parsed.lastHours / 24} d` : `last ${parsed.lastHours} h`];
  if (parsed.techniques?.length) parts.push(parsed.techniques.join(", "));
  if (parsed.severities?.length) parts.push(parsed.severities.join(", "));
  if (parsed.agentIds?.length) parts.push(`${parsed.agentIds.length} host${parsed.agentIds.length === 1 ? "" : "s"}`);
  if (parsed.text) parts.push(`text “${parsed.text}”`);
  return parts.join(" · ");
}

/** "manual only", "every 15 min", "every 2 h", "every day", with "paused" when the hunt is inactive. */
export function describeSchedule(scheduleMinutes: number | null, active: boolean): string {
  if (scheduleMinutes === null) return "manual only";
  let every: string;
  if (scheduleMinutes % 1440 === 0) every = scheduleMinutes === 1440 ? "every day" : `every ${scheduleMinutes / 1440} d`;
  else if (scheduleMinutes % 60 === 0) every = `every ${scheduleMinutes / 60} h`;
  else every = `every ${scheduleMinutes} min`;
  return active ? every : `${every}, paused`;
}

export type RunState = "running" | "ok" | "failed" | "interrupted";

export const STATE_TONE: Record<RunState, Tone> = {
  running: "info",
  ok: "success",
  failed: "danger",
  interrupted: "warning",
};

export const STATE_LABEL: Record<RunState, string> = {
  running: "Running",
  ok: "Done",
  failed: "Failed",
  interrupted: "Did not finish",
};

export type RunLike = { startedAt: Date; finishedAt: Date | null; error: string | null };

/** `finishedAt` null is a run in flight, or one that never finished; an `error` is a failed run. */
export function runState(run: RunLike, now: Date): RunState {
  if (run.error) return "failed";
  if (run.finishedAt) return "ok";
  return now.getTime() - run.startedAt.getTime() < RUNNING_GRACE_MS ? "running" : "interrupted";
}

/** How long a finished run took ("0.4 s", "12 s"), or null while it has not finished. */
export function formatDuration(run: RunLike): string | null {
  if (!run.finishedAt) return null;
  const ms = Math.max(0, run.finishedAt.getTime() - run.startedAt.getTime());
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
}

/**
 * What the "Run now" button tells the user about the answer of `POST /api/hunts/[id]/run`:
 * null when the run completed, a sentence otherwise. The API answers 200 for a run that
 * failed (its `error` is set), 429 when the tenant used its runs for the minute.
 */
export function runResponseMessage(status: number, body: unknown): string | null {
  const record = responseRecord(body);
  if (status >= 200 && status < 300) {
    const run = record.run as { error?: unknown } | undefined;
    return typeof run?.error === "string" && run.error ? `The run failed: ${run.error}` : null;
  }
  return failureMessage(status, record);
}

/** What the "Run now" button tells the user when the run completed: "Done: 12 matches, 3 new." */
export function runSummary(body: unknown): string {
  const record = responseRecord(body);
  const run = record.run as { matchCount?: unknown; newMatchCount?: unknown; truncated?: unknown; incomplete?: unknown } | undefined;
  if (typeof run?.matchCount === "number" && typeof run?.newMatchCount === "number") {
    // An archive run counts up to a ceiling and may not have read every day: say so, never a bare number.
    const matches = `${run.matchCount}${run.truncated === true ? "+" : ""} match${run.matchCount === 1 && run.truncated !== true ? "" : "es"}`;
    return `Done: ${matches}, ${run.newMatchCount} new.${run.incomplete === true ? " The oldest days were not read." : ""}`;
  }
  return "Done.";
}

/** "you" for the signed-in user's own hunt, otherwise "another member": the id stays in a tooltip. */
export function ownerLabel(ownerId: string, userId: string | null | undefined): string {
  return userId && ownerId === userId ? "you" : "another member";
}

/** What the graduation form holds (#618): the platform, and an optional benign lookalike. */
export type GraduationForm = {
  platform: "linux" | "windows" | "macos";
  negativeImage: string;
  negativeCmdline: string;
  negativeNote: string;
};

/**
 * The body of `POST /api/hunts/[id]/graduate` from the form. A negative sample needs both its
 * image and its command line: with one of them it is refused here, not dropped, because a
 * draft made without the negative the person typed would look checked and not be.
 */
export function graduationBody(
  form: GraduationForm
): { ok: true; body: Record<string, unknown> } | { ok: false; message: string } {
  const image = form.negativeImage.trim();
  const cmdline = form.negativeCmdline.trim();
  const note = form.negativeNote.trim();
  if (!image && !cmdline) return { ok: true, body: { platform: form.platform } };
  if (!image || !cmdline) {
    return { ok: false, message: "A benign lookalike needs both the image and the command line, or neither." };
  }
  return { ok: true, body: { platform: form.platform, negative: { image, cmdline, ...(note && { note }) } } };
}

/** The body asking for the IOC-set draft (#934): a set has no platform and no negative sample. */
export const IOC_GRADUATION_BODY = { kind: "ioc" } as const;

export type DraftFile = { path: string; content: string };

/** What the draft button shows of the server's answer. */
export type GraduationResult =
  | { ok: true; files: DraftFile[]; todo: string[] }
  | { ok: false; message: string; problems: string[] };

/** The answer of the graduate endpoint: a draft's files and to-do list, or why there is none. */
export function graduationResult(status: number, body: unknown): GraduationResult {
  const record = responseRecord(body);
  if (status >= 200 && status < 300) return draftResult(record);
  const problems = Array.isArray(record.problems) ? record.problems.filter((p): p is string => typeof p === "string") : [];
  return { ok: false, message: failureMessage(status, record), problems };
}

function draftResult(record: Record<string, unknown>): GraduationResult {
  const { files, todo } = record;
  return isDraftFileList(files) && isStringList(todo)
    ? { ok: true, files, todo }
    : { ok: false, message: "The server's answer was not a draft", problems: [] };
}

function isDraftFileList(value: unknown): value is DraftFile[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((f) => typeof f?.path === "string" && typeof f?.content === "string")
  );
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((t) => typeof t === "string");
}

/** The name a downloaded draft file gets: the file's own, not its path in the content repo. */
export function draftDownloadName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** What the browser asks before a hunt is deleted: the run history goes with it. */
export function deleteConfirmation(name: string): string {
  return `Delete the hunt “${name}” and its run history? This cannot be undone.`;
}

/**
 * What the delete button tells the user, or `null` when the hunt is gone: 204 is this request,
 * 404 an earlier one (another tab, another member), and both leave the list as the user wanted.
 */
export function deleteResponseMessage(status: number, body: unknown): string | null {
  if (status === 204 || status === 404) return null;
  const record = responseRecord(body);
  return failureMessage(status, record);
}

/** A response body's fields, or none when it is not an object. */
function responseRecord(body: unknown): Record<string, unknown> {
  return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
}

/** The server's own `error` when it gave one, otherwise the status. */
function failureMessage(status: number, record: Record<string, unknown>): string {
  return typeof record.error === "string" && record.error ? record.error : `Request failed with status ${status}`;
}
