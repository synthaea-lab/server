import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { NoOrganization } from "@/components/NoOrganization";
import { HuntValidationError } from "@/lib/hunt/hunt";
import { isEventQuery, parseSavedHuntQuery } from "@/lib/hunt/input";
import { searchEventsWithinLimit, type EventPage } from "@/lib/hunt/events-search";
import { eventArchiveFromEnv } from "@/lib/lake/env";
import { EventTable } from "@/components/EventTable";
import { MAX_CONCURRENT_SEARCHES_PER_TENANT, searchFailure, searchWithinLimit, type SearchPage } from "@/lib/hunt/search";
import { describeQuery } from "@/lib/hunt/view";
import { searchHref, type SearchParams } from "@/lib/hunt/search-form";
import { SearchResults } from "@/components/SearchResults";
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
  const hunt = await prisma.hunt.findFirst({ where: { id: params.id, tenantId } });
  if (!hunt) notFound();

  let page: SearchPage | null = null;
  let events: EventPage | null = null;
  let problem: string | null = null;
  try {
    const query = parseSavedHuntQuery(hunt.query);
    const cursor = typeof searchParams.cursor === "string" && searchParams.cursor ? searchParams.cursor : undefined;
    const outcome = isEventQuery(query)
      ? await searchEventsWithinLimit(prisma, eventArchiveFromEnv(), tenantId, query)
      : await searchWithinLimit(prisma, tenantId, { source: "detections", query, cursor });
    if (outcome.status === "busy") {
      problem = `At most ${MAX_CONCURRENT_SEARCHES_PER_TENANT} searches at a time per tenant; try again shortly.`;
    } else if (outcome.status === "lake_off") {
      problem = "The event archive is not available (the telemetry lake is off).";
    } else if (outcome.status === "no_reader") {
      problem = "The event archive cannot be searched: the telemetry lake is on but its store has no reader.";
    } else if (outcome.page.source === "events") {
      events = outcome.page;
    } else {
      page = outcome.page;
    }
  } catch (error) {
    if (error instanceof HuntValidationError) {
      problem = `This hunt's stored query no longer parses (${error.message}). Edit the hunt to repair it.`;
    } else {
      const failure = searchFailure(error);
      if (failure.status === 500) console.error("Hunt matches page error:", error);
      problem = failure.status === 500 ? "The search failed (see the server log)." : failure.message;
    }
  }

  return (
    <div>
      <PageHeader
        back={{ href: `/console/hunts/${hunt.id}`, label: hunt.name }}
        title="Matches now"
        description={<span className="font-mono text-xs">{describeQuery(hunt.query)}</span>}
      />
      {problem && (
        <div className="mb-6">
          <Callout tone="danger" role="alert">
            {problem}
          </Callout>
        </div>
      )}
      {events && <EventMatches events={events} />}
      {page && <SearchResults page={page} olderHref={page.nextCursor ? searchHref(searchParams, page.nextCursor) : null} />}
    </div>
  );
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
