import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { loadFleetAgent, type FleetAgent } from "@/lib/fleet/fleet";
import { loadHostActivity, HOST_DETECTIONS_LISTED, type HostActivity } from "@/lib/fleet/host-activity";
import { formatAge, formatTime } from "@/lib/ui/time";
import { NoOrganization } from "@/components/NoOrganization";
import { HealthFindings } from "@/components/fleet/HostTables";
import { HostCounters } from "@/components/fleet/HostCounters";
import { CaseStatusBadge, HostStatusBadge, SeverityBadge } from "@/components/StateBadges";
import { Badge, Dot } from "@/components/ui/Badge";
import { EmptyState, Footnote, PageHeader, Panel, Section } from "@/components/ui/Page";
import { Stat } from "@/components/ui/Stat";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Host" };

export default async function HostPage({ params }: { params: { id: string } }) {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const now = new Date();

  // Scoped to the session's tenant: another tenant's host is a 404, never its contents.
  const agent = await loadFleetAgent(db, caller.tenantId, params.id, now);
  if (!agent) notFound();
  const activity = await loadHostActivity(db, caller.tenantId, agent.id, now);

  return (
    <div>
      <HostHeader agent={agent} now={now} />
      <HostStats agent={agent} activity={activity} now={now} />
      <div className="mt-10 grid gap-10 xl:grid-cols-[minmax(0,1fr)_320px] xl:gap-8">
        <div className="min-w-0">
          <OpenCases activity={activity} now={now} />
          <RecentDetections activity={activity} />
        </div>
        <aside className="space-y-10">
          <Section title="Health">
            <Panel className="p-4 text-sm">
              {agent.status === "silent" ? (
                <p className="text-danger">
                  {agent.lastSeen
                    ? `No heartbeat since ${formatTime(new Date(agent.lastSeen))}. Everything below is from its last beacon.`
                    : `No heartbeat since it enrolled, ${formatTime(new Date(agent.enrolledAt))}.`}
                </p>
              ) : (
                <HealthFindings agent={agent} />
              )}
            </Panel>
          </Section>
          <Sensors agent={agent} />
          {agent.health && <HostCounters health={agent.health} />}
        </aside>
      </div>
    </div>
  );
}

function HostHeader({ agent, now }: { agent: FleetAgent; now: Date }) {
  return (
    <PageHeader
      back={{ href: "/console/hosts", label: "Hosts" }}
      title={<span className="font-mono">{agent.hostname ?? agent.id}</span>}
      meta={
        <>
          <HostStatusBadge status={agent.status} />
          <Badge>
            <span className="font-mono">{agent.ring}</span>
          </Badge>
          {agent.health && <Badge>agent {agent.health.agentVersion}</Badge>}
          <span className="text-xs text-fg-subtle">
            {agent.lastSeen ? (
              <>
                Last heartbeat <span title={formatTime(new Date(agent.lastSeen))}>{formatAge(new Date(agent.lastSeen), now)}</span>
              </>
            ) : (
              "No heartbeat yet"
            )}
          </span>
        </>
      }
      description={<span className="font-mono text-xs text-fg-subtle">{agent.id}</span>}
    />
  );
}

/** Whether a host's last beacon says how it is now: a silent host's says how it was. */
function currentHealth(agent: FleetAgent): FleetAgent["health"] {
  return agent.status === "silent" ? null : agent.health;
}

/** Why a host's sensors and telemetry are unknown: it stopped reporting, or it never sent a beacon. */
function unknownBecause(agent: FleetAgent, now: Date): string {
  if (agent.status !== "silent") return "no beacon yet";
  if (!agent.lastSeen) return "never sent a heartbeat";
  return `no heartbeat for ${formatAge(new Date(agent.lastSeen), now).replace(" ago", "")}`;
}

/**
 * The host at a glance. A silent host's sensors and telemetry are unknown until it reports again,
 * never "complete".
 */
function HostStats({ agent, activity, now }: { agent: FleetAgent; activity: HostActivity; now: Date }) {
  const health = currentHealth(agent);
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat label="Open cases" value={activity.openCases.length} tone={activity.openCases.length ? "danger" : "success"} />
      <Stat label="Detections, last 24 h" value={activity.recentDetections} />
      {health ? <SensorStat health={health} /> : <Stat label="Sensors reporting" value="Unknown" tone="neutral" detail={unknownBecause(agent, now)} />}
      {health ? (
        <Stat label="Telemetry" value={health.recentLoss ? "Loss" : "Complete"} tone={health.recentLoss ? "warning" : "success"} detail="over the last 10 min" />
      ) : (
        <Stat label="Telemetry" value="Unknown" tone="neutral" detail={unknownBecause(agent, now)} />
      )}
    </div>
  );
}

function SensorStat({ health }: { health: NonNullable<FleetAgent["health"]> }) {
  const silent = health.sensors.filter((sensor) => sensor.silent).length;
  return <Stat label="Sensors reporting" value={`${health.sensors.length - silent} / ${health.sensors.length}`} tone={silent ? "danger" : "success"} />;
}

function OpenCases({ activity, now }: { activity: HostActivity; now: Date }) {
  return (
    <Section title="Open cases">
      {activity.openCases.length === 0 ? (
        <EmptyState title="No open case on this host" />
      ) : (
        <Panel className="divide-y divide-line">
          {activity.openCases.map((case_) => (
            <Link key={case_.id} href={`/console/cases/${case_.id}`} className="flex items-center gap-4 px-4 py-3 transition-colors hover:bg-raised/60">
              <SeverityBadge severity={case_.severity} />
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{case_.title}</span>
              <CaseStatusBadge status={case_.status} />
              <span className="w-20 shrink-0 text-right text-xs text-fg-subtle">{formatAge(case_.createdAt, now)}</span>
            </Link>
          ))}
        </Panel>
      )}
    </Section>
  );
}

function RecentDetections({ activity }: { activity: HostActivity }) {
  return (
    <Section title="Detections" description="Newest first.">
      {activity.detections.length === 0 ? (
        <EmptyState title="No detection on this host" />
      ) : (
        <Table label="Detections">
          <THead>
            <Th>Time</Th>
            <Th>Severity</Th>
            <Th>Technique</Th>
            <Th>Detection</Th>
            <Th>Case</Th>
          </THead>
          <TBody>
            {activity.detections.map((detection) => (
              <Tr key={detection.id}>
                <Td className="whitespace-nowrap text-xs">{formatTime(detection.timestamp)}</Td>
                <Td>
                  <SeverityBadge severity={detection.severity} />
                </Td>
                <Td mono className="text-fg">{detection.technique}</Td>
                <Td>{detection.title ?? "–"}</Td>
                <Td>
                  {detection.caseId ? (
                    <Link href={`/console/cases/${detection.caseId}`} className="text-accent hover:underline">
                      Open
                    </Link>
                  ) : (
                    <span className="text-fg-subtle">not grouped</span>
                  )}
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      )}
      {activity.detections.length === HOST_DETECTIONS_LISTED && <Footnote>Only the {HOST_DETECTIONS_LISTED} newest detections are listed.</Footnote>}
    </Section>
  );
}

function Sensors({ agent }: { agent: FleetAgent }) {
  const sensors = agent.health?.sensors ?? [];
  return (
    <Section title="Sensors" description="Each sensor's pulses since the agent started.">
      {sensors.length === 0 ? (
        <Footnote>No sensor reported yet.</Footnote>
      ) : (
        <Panel className="divide-y divide-line">
          {sensors.map((sensor) => (
            <div key={sensor.name} className="flex items-center justify-between px-4 py-2.5 text-sm">
              <span className="flex items-center gap-2 font-mono text-xs text-fg">
                <Dot tone={sensor.silent ? "danger" : "success"} />
                {sensor.name}
              </span>
              <span className="tabular-nums text-xs text-fg-subtle">{sensor.silent ? "silent" : sensor.pulse_count.toLocaleString("en-US")}</span>
            </div>
          ))}
        </Panel>
      )}
    </Section>
  );
}
