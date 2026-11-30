import { describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db";
import {
  acceptedOutcome,
  foldRows,
  hourBucket,
  recordIngest,
  refusedOutcome,
  windowStart,
  lagOf,
} from "@/lib/ingest/stats";

const LAG = { sumMs: 900, count: 3, maxMs: 500 };
const at = (h: number, m = 0, s = 0) => new Date(Date.UTC(2026, 9, 20, h, m, s));

describe("hourBucket / windowStart", () => {
  it("floors to the start of the hour", () => {
    expect(hourBucket(at(12, 59, 59))).toEqual(at(12));
    expect(hourBucket(at(12))).toEqual(at(12));
  });

  it("starts the window at the bucket the instant one hour ago falls in", () => {
    expect(windowStart(at(12, 30))).toEqual(at(11));
    expect(windowStart(at(12))).toEqual(at(11));
  });
});

describe("lagOf", () => {
  it("sums, counts and keeps the worst age, and is null for no events", () => {
    expect(lagOf([at(11, 59), at(11, 58, 30), at(12)], at(12))).toEqual({ sumMs: 150_000, count: 3, maxMs: 90_000 });
    expect(lagOf([], at(12))).toBeNull();
  });

  it("never goes negative for an event stamped ahead of the server", () => {
    expect(lagOf([at(12, 5)], at(12))).toEqual({ sumMs: 0, count: 1, maxMs: 0 });
  });
});

describe("outcomes", () => {
  it("derives accepted from received and skipped", () => {
    expect(acceptedOutcome(10, 3, LAG)).toEqual({ received: 10, accepted: 7, skipped: 3, refusedStatus: null, lag: LAG });
  });

  it("carries the status of a refusal and takes nothing", () => {
    expect(refusedOutcome(413, 1001)).toEqual({ received: 1001, accepted: 0, skipped: 0, refusedStatus: 413, lag: null });
  });
});

describe("recordIngest", () => {
  /** A client whose upsert fails when awaited, as a query to a database that is down does. */
  const downDatabase = () => {
    const failing = { then: (_: unknown, reject: (error: Error) => void) => reject(new Error("db down")) };
    return { insert: () => ({ values: () => ({ onConflictDoUpdate: () => failing }) }) } as unknown as Db;
  };

  it("never throws: a stats failure must not fail an ingest", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(recordIngest(downDatabase(), "t1", "a1", "events", acceptedOutcome(1, 0, null), at(12))).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalledWith("Ingest stats update failed:", expect.any(Error));
    spy.mockRestore();
  });
});

describe("foldRows", () => {
  const row = (over: Record<string, unknown>) => ({
    agent_id: "a1", kind: "events", last_accepted_at: null,
    refused_4xx: null, refused_5xx: null, skipped: null,
    lag_sum_ms: null, lag_count: null, lag_max_ms: null, ...over,
  });

  it("gives one entry per agent: last time per kind, sums, and the worst lag", () => {
    const m = foldRows([
      row({ kind: "events", last_accepted_at: at(12), refused_4xx: 2, skipped: 3, lag_sum_ms: 6000, lag_count: 3, lag_max_ms: 4000 }),
      row({ kind: "detection", last_accepted_at: at(11), refused_5xx: 1, lag_sum_ms: 10000, lag_count: 1, lag_max_ms: 9000 }),
      row({ agent_id: "a2", kind: "beacon" }),
    ]);
    expect(m.get("a1")).toEqual({
      agentId: "a1",
      lastAccepted: { events: at(12).toISOString(), detection: at(11).toISOString(), beacon: null },
      refused4xx: 2, refused5xx: 1, skipped: 3, lagMeanMs: 4000, lagMaxMs: 9000,
    });
    expect(m.get("a2")?.lastAccepted).toEqual({ events: null, detection: null, beacon: null });
    expect(m.get("a2")?.lagMaxMs).toBeNull();
    expect(m.get("a2")?.lagMeanMs).toBeNull();
  });

  it("ignores a kind it does not know rather than failing the page", () => {
    expect(foldRows([row({ kind: "future", last_accepted_at: at(12) })]).get("a1")?.lastAccepted.events).toBeNull();
  });
});
