import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { NoOrganization } from "@/components/NoOrganization";
import { SEVERITIES } from "@/lib/hunt/hunt";
import { CASE_STATUSES, MAX_CONCURRENT_SEARCHES_PER_TENANT, searchFailure, searchWithinLimit, type SearchPage } from "@/lib/hunt/search";
import { searchFormFromParams, searchHref, searchRequestFromParams, type SearchParams } from "@/lib/hunt/search-form";
import { SearchResults } from "@/components/SearchResults";
import { HuntTabs } from "@/components/HuntTabs";
import { caseStatusLabel } from "@/lib/ui/tone";
import { Button, LinkButton } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { Check, CheckGroup, Field, INPUT_CLASS } from "@/components/ui/Field";
import { PageHeader, Panel } from "@/components/ui/Page";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Search" };

/**
 * Ad-hoc search over detections and cases (#61): a GET form, so a search is a link that can be
 * shared and a page of results is another link. The same validation and limits as the API.
 */
export default async function HuntSearchPage({ searchParams }: { searchParams: SearchParams }) {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const { tenantId } = caller;

  const form = searchFormFromParams(searchParams);
  const asked = searchRequestFromParams(searchParams);
  let page: SearchPage | null = null;
  let problem: string | null = null;
  if (asked.kind === "invalid") {
    problem = asked.error;
  } else if (asked.kind === "request") {
    try {
      const outcome = await searchWithinLimit(prisma, tenantId, asked.request);
      if (outcome.status === "busy") {
        problem = `At most ${MAX_CONCURRENT_SEARCHES_PER_TENANT} searches at a time per tenant; try again shortly.`;
      } else {
        page = outcome.page;
      }
    } catch (error) {
      const failure = searchFailure(error);
      if (failure.status === 500) console.error("Hunt search page error:", error);
      problem = failure.status === 500 ? "The search failed (see the server log)." : failure.message;
    }
  }

  return (
    <div>
      <PageHeader
        title="Hunts"
        description="Look through the detections or the cases of your organization, then save what you found as a hunt. A search is a link: share it, or bookmark it. The event archive is searched by a saved event hunt."
        actions={
          <LinkButton href="/console/hunts/new" variant="primary">
            New hunt
          </LinkButton>
        }
      />
      <HuntTabs current="/console/hunts/search" />

      <form method="get" className="mb-8">
        <Panel className="p-5">
          <div className="grid gap-5 md:grid-cols-[1fr_1fr_2fr]">
            <Field label="Search in" htmlFor="search-source">
              <select id="search-source" name="source" defaultValue={form.source} className={INPUT_CLASS}>
                <option value="detections">Detections</option>
                <option value="cases">Cases</option>
              </select>
            </Field>
            <Field label="Look back (hours)" htmlFor="search-hours">
              <input id="search-hours" name="hours" defaultValue={form.hours} inputMode="numeric" className={INPUT_CLASS} />
            </Field>
            <Field label="ATT&CK techniques" htmlFor="search-techniques">
              <input id="search-techniques" name="techniques" defaultValue={form.techniques} placeholder="T1059, T1003.001" className={`${INPUT_CLASS} font-mono`} />
            </Field>
          </div>
          <div className="mt-5 grid gap-5 md:grid-cols-2">
            <CheckGroup legend="Severity">
              {SEVERITIES.map((s) => (
                <Check key={s} name="severity" value={s} defaultChecked={form.severities.includes(s)}>
                  {s}
                </Check>
              ))}
            </CheckGroup>
            <CheckGroup legend="Case status (cases only)">
              {CASE_STATUSES.map((s) => (
                <Check key={s} name="status" value={s} defaultChecked={form.statuses.includes(s)}>
                  {caseStatusLabel(s)}
                </Check>
              ))}
            </CheckGroup>
          </div>
          <div className="mt-5 grid gap-5 md:grid-cols-2">
            <Field
              label="Text"
              htmlFor="search-text"
              hint="A literal, case-insensitive substring: of the stored event for detections, of the title or description for cases. 3 to 256 characters; a wide window with a rare text is the slow case."
            >
              <input id="search-text" name="text" defaultValue={form.text} className={INPUT_CLASS} />
            </Field>
            <Field label="Host ids (detections only)" htmlFor="search-hosts" hint="One per line or separated by commas.">
              <textarea id="search-hosts" name="hosts" defaultValue={form.hosts} rows={2} className={`${INPUT_CLASS} font-mono`} />
            </Field>
          </div>
          <div className="mt-5 flex justify-end border-t border-line pt-4">
            <Button type="submit" variant="primary">
              Search
            </Button>
          </div>
        </Panel>
      </form>

      {problem && (
        <div className="mb-6">
          <Callout tone="danger" role="alert">
            {problem}
          </Callout>
        </div>
      )}
      {page && <SearchResults page={page} olderHref={page.nextCursor ? searchHref(searchParams, page.nextCursor) : null} />}
    </div>
  );
}
