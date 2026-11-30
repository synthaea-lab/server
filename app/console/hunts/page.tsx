import type { Metadata } from "next";
import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { hunts } from "@/lib/db/schema";
import type { Hunt } from "@/lib/hunt/store";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { describeQuery, describeSchedule, runState, STATE_LABEL, STATE_TONE, type RunLike } from "@/lib/hunt/view";
import { newestRunsByHunt, type HuntRunSummary } from "@/lib/hunt/runs";
import { resultPredatesLatestRun } from "@/lib/hunt/run-view";
import { formatAge, formatTime } from "@/lib/ui/time";
import { DeleteHuntButton } from "@/components/DeleteHuntButton";
import { HuntTabs } from "@/components/HuntTabs";
import { NoOrganization } from "@/components/NoOrganization";
import { Badge } from "@/components/ui/Badge";
import { LinkButton } from "@/components/ui/Button";
import { EmptyState, Footnote, PageHeader } from "@/components/ui/Page";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Hunts" };

/** A tenant may have 200 hunts; one more row says the list was cut. */
const LIST_LIMIT = 200;

/** A hunt that has never run has no summary: it has neither a latest run nor a result. */
const NO_RUNS: HuntRunSummary = { latest: null, result: null };

type HuntList = { hunts: Hunt[]; truncated: boolean; runs: Map<string, HuntRunSummary> };

export default async function HuntsPage() {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const { hunts, truncated, runs } = await loadHuntList(caller.tenantId);
  const now = new Date();

  return (
    <div>
      <PageHeader
        title="Hunts"
        description="Saved searches over the detection store and the event archive, run by hand or on a schedule. A run counts what matches in its window, and how much of it arrived since the previous run."
        actions={<NewHuntButton />}
      />
      <HuntTabs current="/console/hunts" />
      {hunts.length === 0 ? <NoHunts /> : <HuntTable hunts={hunts} runs={runs} now={now} />}
      {truncated && <Footnote>Only the newest {LIST_LIMIT} hunts are listed.</Footnote>}
    </div>
  );
}

async function loadHuntList(tenantId: string): Promise<HuntList> {
  const found = await db.select().from(hunts).where(eq(hunts.tenantId, tenantId)).orderBy(desc(hunts.createdAt)).limit(LIST_LIMIT + 1);
  const listed = found.slice(0, LIST_LIMIT);
  // The newest run of each hunt says what is happening; the newest one with a result has the
  // numbers (they may be older than the newest run, which is then running or failed).
  const runs = await newestRunsByHunt(
    db,
    tenantId,
    listed.map((hunt) => hunt.id)
  );
  return { hunts: listed, truncated: found.length > LIST_LIMIT, runs };
}

function NewHuntButton() {
  return (
    <LinkButton href="/console/hunts/new" variant="primary">
      New hunt
    </LinkButton>
  );
}

function NoHunts() {
  return (
    <EmptyState title="No hunts yet" action={<NewHuntButton />}>
      Save a search to run it again by hand or on a schedule, and be told when it finds something new.
    </EmptyState>
  );
}

function HuntTable({ hunts, runs, now }: { hunts: Hunt[]; runs: Map<string, HuntRunSummary>; now: Date }) {
  return (
    <Table label="Hunts">
      <THead>
        <Th>Hunt</Th>
        <Th>Schedule</Th>
        <Th>Last run</Th>
        <Th align="right">Matches</Th>
        <Th align="right">New</Th>
        <Th>
          <span className="sr-only">Actions</span>
        </Th>
      </THead>
      <TBody>
        {hunts.map((hunt) => (
          <HuntRow key={hunt.id} hunt={hunt} runs={runs.get(hunt.id) ?? NO_RUNS} now={now} />
        ))}
      </TBody>
    </Table>
  );
}

function HuntRow({ hunt, runs, now }: { hunt: Hunt; runs: HuntRunSummary; now: Date }) {
  const { result } = runs;
  return (
    <Tr>
      <Td className="max-w-md">
        <Link href={`/console/hunts/${hunt.id}`} className="font-medium text-fg hover:text-accent">
          {hunt.name}
        </Link>
        <p className="mt-0.5 truncate font-mono text-2xs text-fg-subtle">{describeQuery(hunt.query)}</p>
      </Td>
      <Td className="whitespace-nowrap">{describeSchedule(hunt.scheduleMinutes, hunt.active)}</Td>
      <Td className="whitespace-nowrap">{runs.latest ? <LastRun run={runs.latest} now={now} /> : <span className="text-fg-subtle">Never run</span>}</Td>
      <Td numeric>
        {result ? result.matchCount : "–"}
        {result && resultPredatesLatestRun(runs) && <span className="block text-2xs text-fg-subtle">from {formatTime(result.startedAt)}</span>}
      </Td>
      <Td numeric className={result && result.newMatchCount > 0 ? "font-semibold text-accent" : ""}>
        {result ? result.newMatchCount : "–"}
      </Td>
      <Td className="text-right">
        <DeleteHuntButton huntId={hunt.id} name={hunt.name} />
      </Td>
    </Tr>
  );
}

function LastRun({ run, now }: { run: RunLike; now: Date }) {
  const state = runState(run, now);
  return (
    <span className="flex items-center gap-2">
      <Badge tone={STATE_TONE[state]} dot>
        {STATE_LABEL[state]}
      </Badge>
      <span className="text-xs" title={formatTime(run.startedAt)}>
        {formatAge(run.startedAt, now)}
      </span>
    </span>
  );
}
