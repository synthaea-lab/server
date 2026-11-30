import { db } from "@/lib/db";
import { findTenantHunt } from "@/lib/hunt/store";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { NoOrganization } from "@/components/NoOrganization";
import { HuntValidationError } from "@/lib/hunt/hunt";
import { isEventQuery, parseSavedHuntQuery } from "@/lib/hunt/input";
import { searchEventsWithinLimit, type EventPage } from "@/lib/hunt/events-search";
import { eventArchiveFromEnv } from "@/lib/lake/env";
import { EventTable } from "@/components/EventTable";
import { searchWithinLimit } from "@/lib/hunt/search";
import { huntMatchesFromOutcome, isUnexpectedSearchError, searchErrorProblem, storedQueryProblem, type HuntMatches } from "@/lib/hunt/search-outcome";
import { describeQuery } from "@/lib/hunt/view";
import type { SearchParams } from "@/lib/hunt/search-form";
import { PagedSearchResults } from "@/components/hunts/PagedSearchResults";
import { SearchProblemCallout } from "@/components/hunts/SearchProblemCallout";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Callout } from "@/components/ui/Callout";
import { EmptyState, PageHeader } from "@/components/ui/Page";
import { Table } from "@/components/ui/Table";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Hunt matches" };

/** What a saved hunt's query matches now, newest first. A saved hunt's runs keep counts and ids; this lists the detections. */
export default async function HuntMatchesPage({ params, searchParams }: { params: { id: string }; searchParams: SearchParams }) {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const { tenantId } = caller;

  // Scoped to the session's tenant: another tenant's hunt is a 404, never its contents.
  const hunt = await findTenantHunt(db, tenantId, params.id);
  if (!hunt) notFound();
  const matches = await loadHuntMatches(tenantId, hunt.query, requestedCursor(searchParams));

  return (
    <div>
      <PageHeader
        back={{ href: `/console/hunts/${hunt.id}`, label: hunt.name }}
        title="Matches now"
        description={<span className="font-mono text-xs">{describeQuery(hunt.query)}</span>}
      />
      <HuntMatchesBody matches={matches} searchParams={searchParams} />
    </div>
  );
}

function requestedCursor(searchParams: SearchParams): string | undefined {
  const { cursor } = searchParams;
  return typeof cursor === "string" && cursor ? cursor : undefined;
}

/** Runs the stored query against the source it names: the event archive or the detection store. */
/**
 * The stored query is parsed apart from the search: only its failure means the hunt needs editing.
 * A refused cursor (an old or hand-edited link) is a search error, said as the search says it.
 */
async function loadHuntMatches(tenantId: string, storedQuery: unknown, cursor: string | undefined): Promise<HuntMatches> {
  let query;
  try {
    query = parseSavedHuntQuery(storedQuery);
  } catch (error) {
    if (error instanceof HuntValidationError) return storedQueryProblem(error);
    throw error;
  }
  try {
    const outcome = isEventQuery(query)
      ? await searchEventsWithinLimit(db, eventArchiveFromEnv(), tenantId, query)
      : await searchWithinLimit(db, tenantId, { source: "detections", query, cursor });
    return huntMatchesFromOutcome(outcome);
  } catch (error) {
    if (isUnexpectedSearchError(error)) console.error("Hunt matches page error:", error);
    return searchErrorProblem(error);
  }
}

function HuntMatchesBody({ matches, searchParams }: { matches: HuntMatches; searchParams: SearchParams }) {
  if (matches.kind === "problem") return <SearchProblemCallout message={matches.message} />;
  if (matches.kind === "events") return <EventMatches events={matches.page} />;
  return <PagedSearchResults page={matches.page} searchParams={searchParams} />;
}

/** What an event hunt's query matches in the archive, with what the search could not read. */
function EventMatches({ events }: { events: EventPage }) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-fg-muted">
        The newest {events.rows.length} event{events.rows.length === 1 ? "" : "s"} from {events.from} to {events.to}
        {events.truncated ? "; more matched, narrow the window or add a filter" : ""}
        {events.incomplete ? "; the archive had more files than one search reads, so the oldest days were not read" : ""}.
      </p>
      {events.unknownTypes && (
        <Callout tone="caution" role="status">
          No archived event has the type {events.unknownTypes.map((t) => `"${t}"`).join(", ")} in these days. Check the spelling: the archive names types such as exec, connect and dns_query.
        </Callout>
      )}
      {events.rows.length === 0 ? (
        <EmptyState title="Nothing matches">Widen the window, or remove a filter.</EmptyState>
      ) : (
        <Table label="Matching events">
          <EventTable rows={events.rows} />
        </Table>
      )}
    </div>
  );
}
