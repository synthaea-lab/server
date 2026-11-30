import {
  HuntValidationError,
  MAX_SCHEDULE_MINUTES,
  MIN_SCHEDULE_MINUTES,
  parseHuntQuery,
  type HuntQuery,
} from "@/lib/hunt/hunt";
import { parseEventQuery, type EventQuery } from "@/lib/hunt/events";

/**
 * What a saved hunt's `query` column holds: a detection query (`HuntQuery`, no `kind`) or a query over
 * the raw event archive (`EventQuery`, `kind: "events"`). The `kind` field tells them apart, and each
 * is validated by its own parser, so a body that mixes the two is refused, not guessed at.
 */
export type SavedQuery = HuntQuery | EventQuery;

export function isEventQuery(query: SavedQuery): query is EventQuery {
  return "kind" in query && query.kind === "events";
}

/** Validates untrusted JSON as the query of a saved hunt, whichever source it names; throws `HuntValidationError`. */
export function parseSavedHuntQuery(input: unknown): SavedQuery {
  if (typeof input === "object" && input !== null && !Array.isArray(input) && "kind" in input) return parseEventQuery(input);
  return parseHuntQuery(input);
}

export type HuntInput = {
  name?: string;
  description?: string | null;
  query?: SavedQuery;
  /** `null` clears the schedule (manual only). */
  scheduleMinutes?: number | null;
  active?: boolean;
};

const NAME_MAX = 120;
const DESCRIPTION_MAX = 2000;

/**
 * Validates a create or update body. `partial` (update) allows every field to be
 * absent; a create needs `name` and `query`. Throws `HuntValidationError`.
 */
export function parseHuntInput(body: unknown, partial: boolean): HuntInput {
  const raw = huntInputRecord(body);
  const input: HuntInput = {};
  if (raw.name !== undefined || !partial) input.name = nameField(raw.name);
  if (raw.description !== undefined) input.description = descriptionField(raw.description);
  if (raw.query !== undefined || !partial) input.query = parseSavedHuntQuery(raw.query);
  if (raw.scheduleMinutes !== undefined) input.scheduleMinutes = scheduleMinutesField(raw.scheduleMinutes);
  if (raw.active !== undefined) input.active = activeField(raw.active);
  return input;
}

const HUNT_INPUT_FIELDS = ["name", "description", "query", "scheduleMinutes", "active"];

function huntInputRecord(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HuntValidationError("body must be an object");
  }
  const raw = body as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!HUNT_INPUT_FIELDS.includes(key)) throw new HuntValidationError(`unknown field "${key}"`);
  }
  return raw;
}

function nameField(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (name.length < 1 || name.length > NAME_MAX) {
    throw new HuntValidationError(`name must be 1 to ${NAME_MAX} characters`);
  }
  return name;
}

function descriptionField(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.length > DESCRIPTION_MAX) {
    throw new HuntValidationError(`description must be a string of at most ${DESCRIPTION_MAX} characters`);
  }
  return value;
}

function scheduleMinutesField(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < MIN_SCHEDULE_MINUTES || value > MAX_SCHEDULE_MINUTES) {
    throw new HuntValidationError(
      `scheduleMinutes must be null or an integer from ${MIN_SCHEDULE_MINUTES} to ${MAX_SCHEDULE_MINUTES}`
    );
  }
  return value;
}

function activeField(value: unknown): boolean {
  if (typeof value !== "boolean") throw new HuntValidationError("active must be a boolean");
  return value;
}

/** True when two normalized queries are the same, whatever the key order they were sent in. */
export function sameQuery(a: SavedQuery, b: SavedQuery): boolean {
  const norm = (q: SavedQuery) =>
    JSON.stringify(
      isEventQuery(q)
        ? { ...q, types: q.types ? [...q.types].sort() : undefined, where: q.where ? Object.fromEntries(Object.entries(q.where).sort()) : undefined }
        : {
            ...q,
            techniques: q.techniques ? [...q.techniques].sort() : undefined,
            severities: q.severities ? [...q.severities].sort() : undefined,
            agentIds: q.agentIds ? [...q.agentIds].sort() : undefined,
          }
    );
  return norm(a) === norm(b);
}
