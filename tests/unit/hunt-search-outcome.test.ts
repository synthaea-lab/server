import { describe, expect, it } from "vitest";
import { HuntValidationError } from "@/lib/hunt/hunt";
import type { EventPage } from "@/lib/hunt/events-search";
import { MAX_CONCURRENT_SEARCHES_PER_TENANT, type SearchPage } from "@/lib/hunt/search";
import {
  huntMatchesFromOutcome,
  isUnexpectedSearchError,
  storedQueryProblem,
  searchErrorProblem,
  unavailableSearchProblem,
} from "@/lib/hunt/search-outcome";

const timeout = Object.assign(new Error("aborted"), { name: "TimeoutError" });

describe("unavailableSearchProblem", () => {
  it("names the per-tenant limit when the search is refused as busy", () => {
    expect(unavailableSearchProblem({ status: "busy" }).message).toBe(
      `At most ${MAX_CONCURRENT_SEARCHES_PER_TENANT} searches at a time per tenant; try again shortly.`
    );
  });

  it("says why the event archive cannot be searched", () => {
    expect(unavailableSearchProblem({ status: "lake_off" }).message).toContain("the telemetry lake is off");
    expect(unavailableSearchProblem({ status: "no_reader" }).message).toContain("its store has no reader");
  });
});

describe("searchErrorProblem", () => {
  it("shows the message of an error the analyst can act on", () => {
    expect(searchErrorProblem(new HuntValidationError("cursor is not valid"))).toEqual({ kind: "problem", message: "cursor is not valid" });
    expect(searchErrorProblem(timeout).message).toBe("the search exceeded its time limit and was cancelled");
  });

  it("points to the server log for an unexpected error, without its message", () => {
    expect(searchErrorProblem(new Error("connection refused at 10.0.0.1"))).toEqual({
      kind: "problem",
      message: "The search failed (see the server log).",
    });
  });
});

describe("isUnexpectedSearchError", () => {
  it("is true only for an error the page must log", () => {
    expect(isUnexpectedSearchError(new Error("boom"))).toBe(true);
    expect(isUnexpectedSearchError(new HuntValidationError("bad"))).toBe(false);
    expect(isUnexpectedSearchError(timeout)).toBe(false);
  });
});

describe("storedQueryProblem", () => {
  it("tells the analyst to edit a hunt whose stored query no longer validates", () => {
    expect(storedQueryProblem(new HuntValidationError("query.version must be 1")).message).toBe(
      "This hunt's stored query no longer parses (query.version must be 1). Edit the hunt to repair it."
    );
  });
});

describe("searchErrorProblem", () => {
  // The matches page once said a hunt's stored query no longer parsed when only the link's cursor was bad.
  it("says what was refused, never that the hunt needs editing", () => {
    const problem = searchErrorProblem(new HuntValidationError("cursor is not valid"));
    expect(problem.message).toContain("cursor is not valid");
    expect(problem.message).not.toContain("Edit the hunt");
  });
});

describe("huntMatchesFromOutcome", () => {
  const events: EventPage = { source: "events", rows: [], truncated: false, incomplete: false, from: "2026-11-01", to: "2026-11-07" };
  const detections: SearchPage = { source: "detections", rows: [], nextCursor: null, total: 0 };

  it("keeps the source of the page, so each is listed by its own table", () => {
    expect(huntMatchesFromOutcome({ status: "ok", page: events })).toEqual({ kind: "events", page: events });
    expect(huntMatchesFromOutcome({ status: "ok", page: detections })).toEqual({ kind: "detections", page: detections });
  });

  it("is a problem when the search could not run", () => {
    expect(huntMatchesFromOutcome({ status: "lake_off" })).toEqual(unavailableSearchProblem({ status: "lake_off" }));
  });
});
