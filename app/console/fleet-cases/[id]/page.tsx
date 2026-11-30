import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { FLEET_CASE_DETECTIONS_LIMIT, loadFleetCase, type FleetCaseDetail } from "@/lib/cases/fleet-case-load";
import { describeEntity } from "@/lib/cases/fleet-case-view";
import { formatTime } from "@/lib/ui/time";
import { NoOrganization } from "@/components/NoOrganization";
import { CaseStatusBadge, SeverityBadge } from "@/components/StateBadges";
import { DefinitionList } from "@/components/ui/DefinitionList";
import { Footnote, PageHeader, Section } from "@/components/ui/Page";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";
import { HostLink } from "@/components/EntityLinks";
import { SpreadMap } from "@/components/story/SpreadMap";
import { Timeline } from "@/components/story/Timeline";
import { spreadOrder } from "@/lib/cases/spread";
import { CaseStatusActions } from "@/components/CaseStatusActions";
import { LiveUpdates } from "@/components/LiveUpdates";
import { ownValue } from "@/lib/ui/own-value";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Fleet case" };

const ENTITY_KIND: Record<string, string> = { sha256: "File hash", identity: "Account" };

export default async function FleetCasePage({ params }: { params: { id: string } }) {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const { tenantId } = caller;

  // Scoped to the session's tenant: another tenant's fleet case is a 404, never its contents.
  const fleetCase = await loadFleetCase(prisma, tenantId, params.id);
  if (!fleetCase) notFound();
  const hostname = new Map(fleetCase.agents.map((a) => [a.id, a.hostname]));

  return (
    <div>
      <PageHeader
        back={{ href: "/console/cases", label: "Cases" }}
        title={`Fleet case ${fleetCase.id.slice(0, 8)}`}
        meta={
          <>
            <SeverityBadge severity={fleetCase.severity} />
            <CaseStatusBadge status={fleetCase.status} />
          </>
        }
        description="Detections of several hosts, joined on what they share."
        actions={
          <div className="flex flex-col items-end gap-3">
            <CaseStatusActions kind="fleet_case" id={fleetCase.id} status={fleetCase.status} />
            <LiveUpdates />
          </div>
        }
      />

      <DefinitionList
        items={[
          ...fleetCase.entities.map((e) => ({
            term: `Joined on · ${ownValue(ENTITY_KIND, e.kind) ?? e.kind}`,
            value: (
              <code className="break-all font-mono text-xs" title={describeEntity(e).title}>
                {e.key}
              </code>
            ),
          })),
          {
            term: `Hosts (${fleetCase.agentCount})`,
            value: (
              <span className="flex flex-col gap-0.5 font-mono text-xs">
                {fleetCase.agents.map((a) => (
                  <HostLink key={a.id} id={a.id} hostname={a.hostname} />
                ))}
              </span>
            ),
          },
          { term: "Between", value: `${formatTime(fleetCase.firstAt)} and ${formatTime(fleetCase.lastAt)}` },
        ]}
      />

      <SpreadStory fleetCase={fleetCase} hostname={(id) => hostname.get(id) ?? id.slice(0, 8)} />
      <SpreadTable fleetCase={fleetCase} hostname={hostname} />
    </div>
  );
}

/** How it spread: the shared entity and the hosts it reached, then each host's detections on one time axis. */
function SpreadStory({ fleetCase, hostname }: { fleetCase: FleetCaseDetail; hostname: (id: string) => string }) {
  const entities = fleetCase.entities.map((entity) => ({ kind: ownValue(ENTITY_KIND, entity.kind) ?? entity.kind, label: describeEntity(entity).label, value: entity.key }));
  return (
    <>
      <Section title="Spread">
        <SpreadMap entities={entities} hosts={spreadOrder(fleetCase.detections)} hostname={hostname} />
      </Section>
      <Section title="Timeline" description="A lane per host: the order it reached them in.">
        <Timeline
          points={fleetCase.detections.map((d) => ({ id: d.id, at: d.timestamp, label: d.technique, severity: d.severity, lane: d.agentId }))}
          laneLabel={hostname}
        />
      </Section>
    </>
  );
}

/** The fleet case's detections, oldest first: how it spread from host to host. */
function SpreadTable({ fleetCase, hostname }: { fleetCase: FleetCaseDetail; hostname: Map<string, string | null> }) {
  return (
    <Section title="Detections" description="Oldest first: how it spread.">
      <Table label="Detections">
        <THead>
          <Th>Time</Th>
          <Th>Host</Th>
          <Th>Technique</Th>
          <Th>Severity</Th>
          <Th>Host case</Th>
        </THead>
        <TBody>
          {fleetCase.detections.map((d) => (
            <Tr key={d.id} id={`detection-${d.id}`}>
              <Td className="whitespace-nowrap text-xs">{formatTime(d.timestamp)}</Td>
              <Td>
                <HostLink id={d.agentId} hostname={hostname.get(d.agentId)} />
              </Td>
              <Td mono className="text-fg">{d.technique}</Td>
              <Td>
                <SeverityBadge severity={d.severity} />
              </Td>
              <Td>
                {d.caseId ? (
                  <Link href={`/console/cases/${d.caseId}`} className="text-accent hover:underline">
                    Open case
                  </Link>
                ) : (
                  <span className="text-fg-subtle">none yet</span>
                )}
              </Td>
            </Tr>
          ))}
        </TBody>
      </Table>
      {fleetCase.detectionsTruncated && <Footnote>Only the first {FLEET_CASE_DETECTIONS_LIMIT} detections are listed.</Footnote>}
    </Section>
  );
}
