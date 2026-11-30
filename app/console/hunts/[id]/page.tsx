import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { HUNT_RUN_HISTORY_SELECT, HUNT_RUNS_KEPT } from "@/lib/hunt/hunt";
import { describeQuery, describeSchedule, formatDuration, ownerLabel, runState, STATE_LABEL, STATE_TONE } from "@/lib/hunt/view";
import { isEventQuery, parseSavedHuntQuery } from "@/lib/hunt/input";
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

export default async function HuntPage({ params }: { params: { id: string } }) {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const { tenantId, userId } = caller;

  // Scoped to the session's tenant: another tenant's hunt is a 404, never its contents.
  const hunt = await prisma.hunt.findFirst({ where: { id: params.id, tenantId } });
  if (!hunt) notFound();
  const runs = await prisma.huntRun.findMany({
    where: { huntId: hunt.id, tenantId },
    orderBy: { startedAt: "desc" },
    take: HUNT_RUNS_KEPT,
    // The table shows counts only; the one sample the page shows is read below.
    select: HUNT_RUN_HISTORY_SELECT,
  });
  const now = new Date();
  const isEventHunt = (() => {
    try {
      return isEventQuery(parseSavedHuntQuery(hunt.query));
    } catch {
      return false;
    }
  })();
  // An event hunt's latest run keeps the events it sampled; show them here, so the page says what the run saw.
  // Only the latest run: when it failed there is nothing to show, not an older run's events under a newer label.
  // A run still in progress is skipped, so a failed latest run shows nothing instead of an older run's events.
  const latest = runs.find((run) => run.finishedAt);
  const sampled = isEventHunt && latest && !latest.error ? latest : undefined;
  const sampledRow = sampled ? await prisma.huntRun.findFirst({ where: { id: sampled.id, tenantId }, select: { sampleEvents: true } }) : null;
  const sampleEvents = sampledRow && Array.isArray(sampledRow.sampleEvents) ? (sampledRow.sampleEvents as unknown as EventRow[]) : [];

  return (
    <div>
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

      <Section title="History" description={`The newest ${HUNT_RUNS_KEPT} runs are kept. A run that never finished (the server stopped while it ran) stays in the list as "Did not finish".`}>
        {runs.length === 0 ? (
          <EmptyState title="This hunt has not run yet">Run it now, or wait for its schedule.</EmptyState>
        ) : (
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
              {runs.map((run) => {
                const state = runState(run, now);
                return (
                  <Tr key={run.id}>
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
                      {state === "ok" ? `${run.matchCount}${run.truncated ? "+" : ""}${run.incomplete ? " *" : ""}` : "–"}
                    </Td>
                    <Td numeric title={run.incomplete ? "The oldest days were not read, so late-archived events there are not counted" : undefined}>
                      {state === "ok" ? `${run.newMatchCount}${run.truncated ? "+" : ""}${run.incomplete ? " *" : ""}` : "–"}
                    </Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        )}
      </Section>

      {sampled && sampleEvents.length > 0 && (
        <Section title="Events of the latest run" description={`Run started ${formatTime(sampled.startedAt)}, query v${sampled.queryVersion}. The newest ${sampleEvents.length} of ${sampled.matchCount}${sampled.truncated ? "+" : ""} events, typed columns only.`}>
          <Table label="Sampled events">
            <EventTable rows={sampleEvents} />
          </Table>
          <Footnote>
            A count with + is a floor (a run counts up to 1000); * means the archive had more files than one run reads, so the oldest days were not read.
            New counts events written to the archive after the previous run started; with + it is a floor too, since the rows a truncated run cuts are the oldest stamps.
          </Footnote>
        </Section>
      )}

      <Section title="Graduate to content">
        {isEventHunt ? (
          <Footnote>A hunt over the event archive cannot be graduated: rule and IOC drafts are made from detections.</Footnote>
        ) : (
          <GraduateHuntButton huntId={hunt.id} />
        )}
      </Section>
    </div>
  );
}
