import { describe, expect, it } from "vitest";
import {
  acceptWellFormedEvents,
  MAX_BODY_BYTES,
  MAX_EVENTS_PER_BATCH,
  parseEventBatch,
} from "@/lib/ingest/event-batch";

const NOW = new Date("2026-11-30T12:00:00Z");

describe("parseEventBatch", () => {
  it("answers the events array of a well-formed body", () => {
    expect(parseEventBatch('{"agent_id":null,"events":[{"type":"exec"}]}')).toEqual({ ok: true, events: [{ type: "exec" }] });
  });

  it("refuses a body over the byte ceiling with 413 before parsing it", () => {
    const raw = "x".repeat(MAX_BODY_BYTES + 1);
    expect(parseEventBatch(raw)).toEqual({ ok: false, refusal: { error: "Payload too large", status: 413, received: 0 } });
  });

  it.each([
    ["{not json", "Body is not valid JSON"],
    ["null", "Missing 'events' array"],
    ['{"events":{}}', "Missing 'events' array"],
  ])("refuses %j with 400", (raw, error) => {
    expect(parseEventBatch(raw)).toEqual({ ok: false, refusal: { error, status: 400, received: 0 } });
  });

  it("refuses more events than a batch may hold with 413, counting what it received", () => {
    const raw = JSON.stringify({ events: Array.from({ length: MAX_EVENTS_PER_BATCH + 1 }, () => ({})) });
    expect(parseEventBatch(raw)).toEqual({
      ok: false,
      refusal: { error: `At most ${MAX_EVENTS_PER_BATCH} events per batch`, status: 413, received: MAX_EVENTS_PER_BATCH + 1 },
    });
  });
});

describe("acceptWellFormedEvents", () => {
  it("skips an entry that is not an object with a string type", () => {
    const events = [{ type: "exec" }, null, 7, { type: 3 }, { type: "connect" }];
    const accepted = acceptWellFormedEvents(events, null, NOW);
    expect(accepted.accepted).toBe(2);
    expect(accepted.lakeEvents).toEqual([{ type: "exec" }, { type: "connect" }]);
    expect(accepted.items).toHaveLength(2);
  });

  it("keeps each accepted event's source text for the lake when the sources line up", () => {
    const events = [{ type: "exec" }, null];
    const accepted = acceptWellFormedEvents(events, ['{"type":"exec"}', "null"], NOW);
    expect(accepted.lakeEvents).toEqual(['{"type":"exec"}']);
  });

  it("falls back to the parsed events when the sources do not line up", () => {
    const accepted = acceptWellFormedEvents([{ type: "exec" }], ['{"type":"exec"}', "{}"], NOW);
    expect(accepted.lakeEvents).toEqual([{ type: "exec" }]);
  });

  it("dates an event without a usable timestamp now", () => {
    expect(acceptWellFormedEvents([{ type: "exec" }], null, NOW).items[0].at).toEqual(NOW);
  });
});
