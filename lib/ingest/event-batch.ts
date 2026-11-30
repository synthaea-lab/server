import { eventTime } from "@/lib/ingest/event-time";
import { extractObservations, type Observation } from "@/lib/prevalence/prevalence";

/** Body ceiling, checked on the bytes actually read (not the Content-Length header). */
export const MAX_BODY_BYTES = 4 * 1024 * 1024;
/** The agent sends batches of 100 (`transport::DEFAULT_BATCH_SIZE`); this is headroom, not a target. */
export const MAX_EVENTS_PER_BATCH = 1000;

/** Why a batch is refused whole, with the status to answer and how many events it held. */
export type BatchRefusal = { error: string; status: number; received: number };

export type ParsedEventBatch = { ok: true; events: unknown[] } | { ok: false; refusal: BatchRefusal };

/**
 * The `events` array of an ingest body (`{ agent_id, events }`), or why the batch is refused:
 * too large (413), not JSON or with no `events` array (400), or more events than a batch may
 * hold (413). Pure.
 */
export function parseEventBatch(raw: string): ParsedEventBatch {
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return refused("Payload too large", 413);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return refused("Body is not valid JSON", 400);
  }
  const events = (body as { events?: unknown } | null)?.events;
  if (!Array.isArray(events)) return refused("Missing 'events' array", 400);
  if (events.length > MAX_EVENTS_PER_BATCH) {
    return refused(`At most ${MAX_EVENTS_PER_BATCH} events per batch`, 413, events.length);
  }
  return { ok: true, events };
}

function refused(error: string, status: number, received = 0): ParsedEventBatch {
  return { ok: false, refusal: { error, status, received } };
}

/** An accepted event's time and what it adds to fleet prevalence. */
export type AcceptedEventItem = { at: Date; observations: Observation[] };

export type AcceptedEvents = {
  /** How many events were well formed; the rest of the batch is skipped. */
  accepted: number;
  /** What the lake keeps of each accepted event: its source text when it is known, else the parsed value. */
  lakeEvents: unknown[];
  items: AcceptedEventItem[];
};

/**
 * The well-formed events of a batch: objects with a string `type`. A malformed entry is skipped,
 * not a reason to reject the batch: one bad event would otherwise make the agent retry the same
 * segment until it gives up and discards the good ones with it.
 *
 * `sources` is each event's text as received (`eventSources`), used for the lake only when it
 * lines up with `events`: the parsed value rounds integers above 2^53. Pure.
 */
export function acceptWellFormedEvents(events: unknown[], sources: string[] | null, now: Date): AcceptedEvents {
  const sourcesLineUp = sources !== null && sources.length === events.length;
  const accepted: AcceptedEvents = { accepted: 0, lakeEvents: [], items: [] };
  events.forEach((event, index) => {
    if (!isWellFormedEvent(event)) return;
    accepted.accepted += 1;
    accepted.lakeEvents.push(sourcesLineUp ? sources[index] : event);
    accepted.items.push({ at: eventTime(event, now), observations: extractObservations(event) });
  });
  return accepted;
}

function isWellFormedEvent(event: unknown): event is Record<string, unknown> & { type: string } {
  return typeof event === "object" && event !== null && typeof (event as { type?: unknown }).type === "string";
}
