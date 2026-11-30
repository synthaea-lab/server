import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { NoOrganization } from "@/components/NoOrganization";
import { SEVERITIES } from "@/lib/hunt/hunt";
import { CASE_STATUSES, searchWithinLimit, type SearchPage } from "@/lib/hunt/search";
import { isUnexpectedSearchError, searchErrorProblem, unavailableSearchProblem, type SearchProblem } from "@/lib/hunt/search-outcome";
import { searchFormFromParams, searchRequestFromParams, type SearchForm, type SearchParams } from "@/lib/hunt/search-form";
import { PagedSearchResults } from "@/components/hunts/PagedSearchResults";
import { SearchProblemCallout } from "@/components/hunts/SearchProblemCallout";
import { HuntTabs } from "@/components/HuntTabs";
import { caseStatusLabel } from "@/lib/ui/tone";
import { Button, LinkButton } from "@/components/ui/Button";
import { Check, CheckGroup, Field, INPUT_CLASS } from "@/components/ui/Field";
import { PageHeader, Panel } from "@/components/ui/Page";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Search" };

/** What the page shows under the form: nothing before the form is submitted. */
type SearchResult = { kind: "none" } | SearchProblem | { kind: "results"; page: SearchPage };

/**
 * Ad-hoc search over detections and cases (#61): a GET form, so a search is a link that can be
 * shared and a page of results is another link. The same validation and limits as the API.
 */
export default async function HuntSearchPage({ searchParams }: { searchParams: SearchParams }) {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const result = await loadSearchResult(caller.tenantId, searchParams);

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
      <SearchFormPanel form={searchFormFromParams(searchParams)} />
      {result.kind === "problem" && <SearchProblemCallout message={result.message} />}
      {result.kind === "results" && <PagedSearchResults page={result.page} searchParams={searchParams} />}
    </div>
  );
}

async function loadSearchResult(tenantId: string, searchParams: SearchParams): Promise<SearchResult> {
  const asked = searchRequestFromParams(searchParams);
  if (asked.kind === "none") return asked;
  if (asked.kind === "invalid") return { kind: "problem", message: asked.error };
  try {
    const outcome = await searchWithinLimit(prisma, tenantId, asked.request);
    return outcome.status === "ok" ? { kind: "results", page: outcome.page } : unavailableSearchProblem(outcome);
  } catch (error) {
    if (isUnexpectedSearchError(error)) console.error("Hunt search page error:", error);
    return searchErrorProblem(error);
  }
}

/** The search as submitted, refilled so the analyst can change one field and search again. */
function SearchFormPanel({ form }: { form: SearchForm }) {
  return (
    <form method="get" className="mb-8">
      <Panel className="p-5">
        <ScopeFields form={form} />
        <ChoiceFields form={form} />
        <TextFields form={form} />
        <div className="mt-5 flex justify-end border-t border-line pt-4">
          <Button type="submit" variant="primary">
            Search
          </Button>
        </div>
      </Panel>
    </form>
  );
}

function ScopeFields({ form }: { form: SearchForm }) {
  return (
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
  );
}

function ChoiceFields({ form }: { form: SearchForm }) {
  return (
    <div className="mt-5 grid gap-5 md:grid-cols-2">
      <CheckGroup legend="Severity">
        {SEVERITIES.map((severity) => (
          <Check key={severity} name="severity" value={severity} defaultChecked={form.severities.includes(severity)}>
            {severity}
          </Check>
        ))}
      </CheckGroup>
      <CheckGroup legend="Case status (cases only)">
        {CASE_STATUSES.map((status) => (
          <Check key={status} name="status" value={status} defaultChecked={form.statuses.includes(status)}>
            {caseStatusLabel(status)}
          </Check>
        ))}
      </CheckGroup>
    </div>
  );
}

function TextFields({ form }: { form: SearchForm }) {
  return (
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
  );
}
