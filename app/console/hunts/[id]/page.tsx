import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { Hunt, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { HUNT_RUN_HISTORY_SELECT, HUNT_RUNS_KEPT } from "@/lib/hunt/hunt";
import { describeQuery, describeSchedule, formatDuration, ownerLabel, runState, STATE_LABEL, STATE_TONE } from "@/lib/hunt/view";
import { countFloorLabel, isEventHunt, latestSampledRun, runCountLabel, sampleEventRows } from "@/lib/hunt/run-view";
import type { EventRow } from "@/lib/hunt/events-search";
import { formatTime } from "@/lib/ui/time";
import { NoOrganization } from "@/components/NoOrganization";
import { RunHuntButton } from "@/components/RunHuntButton";
import { GraduateHuntButton } from "@/components/GraduateHuntButton";
import { EventTable } from "@/components/EventTable";
import { Badge } from "@/components/ui/Badge";
import { LinkButton } from "@/components/ui/Button";
import { DefinitionList } from "@/components/ui/DefinitionList";
import { EmptyState, Footnote, PageHeader, Panel, Section } from "@/components/ui/Page";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Hunt" };

type HistoryRun = Prisma.HuntRunGetPayload<{ select: typeof HUNT_RUN_HISTORY_SELECT }>;

/** The latest run's sampled events, with the run they came from. */
type RunSample = { run: HistoryRun; events: EventRow[] };

export default async function HuntPage({ params }: { params: { id: string } }) {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const { tenantId, userId } = caller;

  // Scoped to the session's tenant: another tenant's hunt is a 404, never its contents.
  const hunt = await prisma.hunt.findFirst({ where: { id: params.id, tenantId } });
  if (!hunt) notFound();
  const runs = await loadRunHistory(hunt.id, tenantId);
  const eventHunt = isEventHunt(hunt.query);
  const sample = await loadLatestSample(latestSampledRun(runs, eventHunt), tenantId);

  return (
    <div>
      <HuntHeader hunt={hunt} />
      <HuntDefinition hunt={hunt} userId={userId} />
      <Section title="History" description={`The newest ${HUNT_RUNS_KEPT} runs are kept. A run that never finished (the server stopped while it ran) stays in the list as "Did not finish".`}>
        <RunHistory runs={runs} now={new Date()} />
      </Section>
      {sample && <SampledEvents sample={sample} />}
      <Section title="Graduate to content">
        {eventHunt ? (
          <Footnote>A hunt over the event archive cannot be graduated: rule and IOC drafts are made from detections.</Footnote>
        ) : (
          <GraduateHuntButton huntId={hunt.id} />
        )}
      </Section>
    </div>
  );
}

function loadRunHistory(huntId: string, tenantId: string): Promise<HistoryRun[]> {
  return prisma.huntRun.findMany({
    where: { huntId, tenantId },
    orderBy: { startedAt: "desc" },
    take: HUNT_RUNS_KEPT,
    // The table shows counts only; the one sample the page shows is read by `loadLatestSample`.
    select: HUNT_RUN_HISTORY_SELECT,
  });
}

/** The events an event hunt's latest run sampled, so the page says what the run saw; none is no sample. */
async function loadLatestSample(run: HistoryRun | null, tenantId: string): Promise<RunSample | null> {
  if (!run) return null;
  const stored = await prisma.huntRun.findFirst({ where: { id: run.id, tenantId }, select: { sampleEvents: true } });
  const events = sampleEventRows(stored?.sampleEvents);
  return events.length > 0 ? { run, events } : null;
}

function HuntHeader({ hunt }: { hunt: Hunt }) {
  return (
    <PageHeader
      back={{ href: "/console/hunts", label: "Hunts" }}
      title={hunt.name}
      description={hunt.description}
      meta={<Badge tone={hunt.active ? "success" : "neutral"} dot>{describeSchedule(hunt.scheduleMinutes, hunt.active)}</Badge>}
      actions={
        <>
          <LinkButton href={`/console/hunts/${hunt.id}/matches`}>Matches now</LinkButton>
          <LinkButton href={`/console/hunts/${hunt.id}/edit`}>Edit</LinkButton>
          <RunHuntButton huntId={hunt.id} />
        </>
      }
    />
  );
}

function HuntDefinition({ hunt, userId }: { hunt: Hunt; userId: string | null | undefined }) {
  return (
    <>
      <DefinitionList
        items={[
          { term: `Query · version ${hunt.version}`, value: <span className="font-mono text-xs">{describeQuery(hunt.query)}</span> },
          { term: "Schedule", value: describeSchedule(hunt.scheduleMinutes, hunt.active) },
          {
            term: "Created",
            value: (
              <>
                {formatTime(hunt.createdAt)} by <span title={hunt.ownerId}>{ownerLabel(hunt.ownerId, userId)}</span>
              </>
            ),
          },
        ]}
      />
      <details className="group mt-3">
        <summary className="cursor-pointer select-none text-xs font-medium text-fg-subtle hover:text-fg">Stored query (JSON)</summary>
        <Panel className="mt-2">
          <pre className="overflow-x-auto p-4 font-mono text-xs leading-5 text-fg-muted">{JSON.stringify(hunt.query, null, 2)}</pre>
        </Panel>
      </details>
    </>
  );
}

function RunHistory({ runs, now }: { runs: HistoryRun[]; now: Date }) {
  if (runs.length === 0) return <EmptyState title="This hunt has not run yet">Run it now, or wait for its schedule.</EmptyState>;
  return (
    <Table label="Run history">
      <THead>
        <Th>Started</Th>
        <Th>Result</Th>
        <Th>Trigger</Th>
        <Th>Query</Th>
        <Th>Took</Th>
        <Th align="right">Matches</Th>
        <Th align="right">New</Th>
      </THead>
      <TBody>
        {runs.map((run) => (
          <RunHistoryRow key={run.id} run={run} now={now} />
        ))}
      </TBody>
    </Table>
  );
}

function RunHistoryRow({ run, now }: { run: HistoryRun; now: Date }) {
  const state = runState(run, now);
  const succeeded = state === "ok";
  return (
    <Tr>
      <Td className="whitespace-nowrap text-xs">{formatTime(run.startedAt)}</Td>
      <Td>
        <Badge tone={STATE_TONE[state]} dot>
          {STATE_LABEL[state]}
        </Badge>
        {run.error && <span className="ml-2 text-xs text-danger">{run.error}</span>}
      </Td>
      <Td>{run.trigger}</Td>
      <Td mono>v{run.queryVersion}</Td>
      <Td className="whitespace-nowrap">{formatDuration(run) ?? "–"}</Td>
      <Td numeric title={run.incomplete ? "The oldest days were not read" : undefined}>
        {succeeded ? runCountLabel(run.matchCount, run) : "–"}
      </Td>
      <Td numeric title={run.incomplete ? "The oldest days were not read, so late-archived events there are not counted" : undefined}>
        {succeeded ? runCountLabel(run.newMatchCount, run) : "–"}
      </Td>
    </Tr>
  );
}

function SampledEvents({ sample: { run, events } }: { sample: RunSample }) {
  return (
    <Section
      title="Events of the latest run"
      description={`Run started ${formatTime(run.startedAt)}, query v${run.queryVersion}. The newest ${events.length} of ${countFloorLabel(run.matchCount, run.truncated)} events, typed columns only.`}
    >
      <Table label="Sampled events">
        <EventTable rows={events} />
      </Table>
      <Footnote>
        A count with + is a floor (a run counts up to 1000); * means the archive had more files than one run reads, so the oldest days were not read.
        New counts events written to the archive after the previous run started; with + it is a floor too, since the rows a truncated run cuts are the oldest stamps.
      </Footnote>
    </Section>
  );
}
