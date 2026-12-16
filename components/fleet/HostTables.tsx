import Link from "next/link";
import type { ReactNode } from "react";
import type { FleetAgent } from "@/lib/fleet/fleet";
import { correlatorSheddingSummary, etwSheddingSummary, iocFeedSummary, misorderingSummary, ringLossSummary } from "@/lib/fleet/health";
import { fleetViewHref, hostSignals } from "@/lib/fleet/view";
import { formatAge, formatTime } from "@/lib/ui/time";
import { HostStatusBadge } from "@/components/StateBadges";
import { HostLink } from "@/components/EntityLinks";
import type { HostCounts } from "@/lib/fleet/host-activity";
import { Badge } from "@/components/ui/Badge";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";

/**
 * The fleet page's host tables, one per view. Each row is one agent's latest beacon; a host that
 * is silent or never sent one shows "—" (unknown), never a zero it did not report.
 */

type Health = NonNullable<FleetAgent["health"]>;

function HostCell({ agent }: { agent: FleetAgent }) {
  return (
    <Td className="whitespace-nowrap">
      <HostLink id={agent.id} hostname={agent.hostname} />
      {agent.health && <span className="block text-2xs text-fg-subtle">agent {agent.health.agentVersion}</span>}
    </Td>
  );
}

/** A cell read from the beacon, "—" when the host has none. */
function BeaconTd({ agent, numeric = false, children }: { agent: FleetAgent; numeric?: boolean; children: (health: Health) => ReactNode }) {
  return <Td numeric={numeric}>{agent.health ? children(agent.health) : "—"}</Td>;
}

/** Status, activity and the beacon's verdicts: the table an operator scans first. */
export function HostsTable({ agents, counts, now }: { agents: FleetAgent[]; counts: Map<string, HostCounts>; now: Date }) {
  return (
    <Table label="Hosts">
      <THead>
        <Th>Host</Th>
        <Th>Status</Th>
        <Th>Ring</Th>
        <Th>Last heartbeat</Th>
        <Th align="right">Open cases</Th>
        <Th align="right">Detections, 24 h</Th>
        <Th>Health</Th>
      </THead>
      <TBody>
        {agents.map((agent) => {
          const openCases = counts.get(agent.id)?.openCases ?? 0;
          return (
            <Tr key={agent.id}>
              <HostCell agent={agent} />
              <Td>
                <HostStatusBadge status={agent.status} />
              </Td>
              <Td mono>{agent.ring}</Td>
              <Td className="whitespace-nowrap" title={agent.lastSeen ? formatTime(new Date(agent.lastSeen)) : undefined}>
                {agent.lastSeen ? formatAge(new Date(agent.lastSeen), now) : <span className="text-fg-subtle">Never</span>}
              </Td>
              <Td numeric>{openCases ? <Badge tone="danger">{openCases}</Badge> : 0}</Td>
              <Td numeric>{counts.get(agent.id)?.recentDetections ?? 0}</Td>
              <Td>
                <HealthFindings agent={agent} />
              </Td>
            </Tr>
          );
        })}
      </TBody>
    </Table>
  );
}

/**
 * What is wrong with a host's telemetry, in a few chips: its silent sensors, a recent loss, and the
 * loss counters that moved. A silent host's last beacon is old news: unknown now, not "none".
 */
export function HealthFindings({ agent }: { agent: FleetAgent }) {
  const health = agent.status === "silent" ? null : agent.health;
  if (!health) return <span className="text-fg-subtle">—</span>;
  const silentSensors = health.sensors.filter((sensor) => sensor.silent);
  const signals = hostSignals(health);
  if (silentSensors.length === 0 && !health.recentLoss && signals.length === 0) return <span className="text-fg-subtle">No loss</span>;
  return (
    <span className="flex max-w-md flex-wrap gap-1">
      {silentSensors.map((sensor) => (
        <Badge key={sensor.name} tone="danger">
          <span className="font-mono">{sensor.name}</span> silent
        </Badge>
      ))}
      {health.recentLoss && <Badge tone="warning">Lost telemetry in the last 10 min</Badge>}
      {signals.map((signal) => (
        <Link key={signal.label} href={fleetViewHref(signal.view)}>
          <Badge>
            <span className="tabular-nums">{signal.count}</span> {signal.label}
          </Badge>
        </Link>
      ))}
    </span>
  );
}

/** What the agent itself dropped, could not write, or restarted for. */
export function PipelineTable({ agents }: { agents: FleetAgent[] }) {
  return (
    <Table label="Agent pipeline">
      <THead>
        <Th>Host</Th>
        <Th align="right">Spool dropped</Th>
        <Th align="right">Enrich dropped</Th>
        <Th align="right">Spool backlog</Th>
        <Th align="right">Alerts not written</Th>
        <Th>Rarity evidence</Th>
        <Th align="right">Watchdog restarts</Th>
        <Th align="right">Tamper events</Th>
      </THead>
      <TBody>
        {agents.map((agent) => (
          <Tr key={agent.id}>
            <HostCell agent={agent} />
            <BeaconTd agent={agent} numeric>{(h) => h.spoolDropped}</BeaconTd>
            <BeaconTd agent={agent} numeric>{(h) => h.enrichDropped}</BeaconTd>
            <BeaconTd agent={agent} numeric>{(h) => `${h.spoolBytes} B`}</BeaconTd>
            <BeaconTd agent={agent} numeric>{(h) => h.alertsDropped}</BeaconTd>
            <BeaconTd agent={agent}>{(h) => `${h.rarityApplied} applied, ${h.rarityWithheld} withheld, ${h.rarityUnapplied} lost`}</BeaconTd>
            <BeaconTd agent={agent} numeric>{(h) => h.watchdogRestarts}</BeaconTd>
            <BeaconTd agent={agent} numeric>{(h) => h.tamperEvents}</BeaconTd>
          </Tr>
        ))}
      </TBody>
    </Table>
  );
}

/** What the sensors' caches and buffers shed: the events the rules never saw whole. */
export function SensorsTable({ agents }: { agents: FleetAgent[] }) {
  return (
    <Table label="Sensors">
      <THead>
        <Th>Host</Th>
        <Th>Parent images evicted</Th>
        <Th>IOC feed</Th>
        <Th>ETW caches shed</Th>
        <Th>Correlator shed</Th>
        <Th>eBPF events lost</Th>
        <Th>Events out of order</Th>
      </THead>
      <TBody>
        {agents.map((agent) => (
          <Tr key={agent.id}>
            <HostCell agent={agent} />
            <BeaconTd agent={agent}>{(h) => `${h.parentImageEvictedLive} live, ${h.parentImageEvictedDead} exited`}</BeaconTd>
            <BeaconTd agent={agent}>{(h) => iocFeedSummary(h)}</BeaconTd>
            <BeaconTd agent={agent}>{(h) => etwSheddingSummary(h.etwShedding)}</BeaconTd>
            <BeaconTd agent={agent}>{(h) => correlatorSheddingSummary(h.correlatorShedding)}</BeaconTd>
            <BeaconTd agent={agent}>{(h) => ringLossSummary(h.ringLoss)}</BeaconTd>
            <BeaconTd agent={agent}>{(h) => misorderingSummary(h.misordering)}</BeaconTd>
          </Tr>
        ))}
      </TBody>
    </Table>
  );
}
