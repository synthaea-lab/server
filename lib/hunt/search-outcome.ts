import { HuntValidationError } from "@/lib/hunt/hunt";
import type { EventPage, EventSearchOutcome } from "@/lib/hunt/events-search";
import { MAX_CONCURRENT_SEARCHES_PER_TENANT, searchFailure, type SearchOutcome, type SearchPage } from "@/lib/hunt/search";

/**
 * What a console page shows of a search (#61): either a page of results or the one sentence that
 * says why there is none. The pages render the sentence as is, so it is written for the analyst.
 */
export type SearchProblem = { kind: "problem"; message: string };

/** What a saved hunt's query matches now: detections and events are listed by different tables. */
export type HuntMatches = SearchProblem | { kind: "events"; page: EventPage } | { kind: "detections"; page: SearchPage };

type UnavailableSearch = Exclude<SearchOutcome | EventSearchOutcome, { status: "ok" }>;

const UNAVAILABLE_MESSAGE: Record<UnavailableSearch["status"], string> = {
  busy: `At most ${MAX_CONCURRENT_SEARCHES_PER_TENANT} searches at a time per tenant; try again shortly.`,
  lake_off: "The event archive is not available (the telemetry lake is off).",
  no_reader: "The event archive cannot be searched: the telemetry lake is on but its store has no reader.",
};

export function unavailableSearchProblem(outcome: UnavailableSearch): SearchProblem {
  return { kind: "problem", message: UNAVAILABLE_MESSAGE[outcome.status] };
}

/** A failure the analyst cannot act on, which the page logs: its message is not shown. */
export function isUnexpectedSearchError(error: unknown): boolean {
  return searchFailure(error).status === 500;
}

/** What a thrown search error tells the analyst: the limit it hit, or that the server log has the rest. */
export function searchErrorProblem(error: unknown): SearchProblem {
  const message = isUnexpectedSearchError(error) ? "The search failed (see the server log)." : searchFailure(error).message;
  return { kind: "problem", message };
}

/**
 * What a thrown error tells the analyst on a saved hunt's matches: a validation error means the stored
 * query was saved under rules that have since changed, which only editing the hunt repairs.
 */
export function savedHuntSearchErrorProblem(error: unknown): SearchProblem {
  if (error instanceof HuntValidationError) {
    return { kind: "problem", message: `This hunt's stored query no longer parses (${error.message}). Edit the hunt to repair it.` };
  }
  return searchErrorProblem(error);
}

export function huntMatchesFromOutcome(outcome: SearchOutcome | EventSearchOutcome): HuntMatches {
  if (outcome.status !== "ok") return unavailableSearchProblem(outcome);
  const { page } = outcome;
  return page.source === "events" ? { kind: "events", page } : { kind: "detections", page };
}
