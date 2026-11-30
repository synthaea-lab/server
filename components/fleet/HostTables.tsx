import Link from "next/link";
import type { ReactNode } from "react";
import type { FleetAgent } from "@/lib/fleet/fleet";
import { etwSheddingSummary, iocFeedSummary, misorderingSummary, ringLossSummary } from "@/lib/fleet/health";
import { fleetViewHref, hostSignals } from "@/lib/fleet/view";
import { formatAge, formatTime } from "@/lib/ui/time";
import { HostStatusBadge } from "@/components/StateBadges";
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
      <span className="block font-mono text-xs font-medium text-fg">{agent.hostname ?? agent.id}</span>
      {agent.health && <span className="text-2xs text-fg-subtle">agent {agent.health.agentVersion}</span>}
    </Td>
  );
}

/** A cell read from the beacon, "—" when the host has none. */
function BeaconTd({ agent, numeric = false, children }: { agent: FleetAgent; numeric?: boolean; children: (health: Health) => ReactNode }) {
  return <Td numeric={numeric}>{agent.health ? children(agent.health) : "—"}</Td>;
}

function Signals({ health }: { health: Health }) {
  const signals = hostSignals(health);
  if (signals.length === 0) return <span className="text-fg-subtle">none</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {signals.map((signal) => (
        <Link key={signal.label} href={fleetViewHref(signal.view)}>
          <Badge tone="warning">
            <span className="tabular-nums">{signal.count}</span> {signal.label}
          </Badge>
        </Link>
      ))}
    </span>
  );
}

/** Status, ring and the beacon's verdicts: the table an operator scans first. */
export function HostsTable({ agents, now }: { agents: FleetAgent[]; now: Date }) {
  return (
    <Table label="Hosts">
      <THead>
        <Th>Host</Th>
        <Th>Status</Th>
        <Th>Ring</Th>
        <Th>Last heartbeat</Th>
        <Th>Silent sensors</Th>
        <Th>Telemetry loss</Th>
        <Th>Losses since start</Th>
      </THead>
      <TBody>
        {agents.map((agent) => {
          // A silent host's last beacon is old news: its verdicts are unknown now, not "none".
          const reported = agent.status === "silent" ? null : agent.health;
          const silentSensors = agent.health?.sensors.filter((s) => s.silent).map((s) => s.name) ?? [];
          return (
            <Tr key={agent.id}>
              <HostCell agent={agent} />
              <Td>
                <HostStatusBadge status={agent.status} />
              </Td>
              <Td mono>{agent.ring}</Td>
              <Td className="whitespace-nowrap" title={formatTime(new Date(agent.lastSeen))}>
                {formatAge(new Date(agent.lastSeen), now)}
              </Td>
              <Td>{reported ? silentSensors.join(", ") || "none" : "—"}</Td>
              <Td>
                {!reported ? "—" : reported.recentLoss ? <span className="text-warning">Lost telemetry in the last 10 min</span> : "none recent"}
              </Td>
              <Td>{agent.health ? <Signals health={agent.health} /> : "—"}</Td>
            </Tr>
          );
        })}
      </TBody>
    </Table>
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
            <BeaconTd agent={agent}>{(h) => ringLossSummary(h.ringLoss)}</BeaconTd>
            <BeaconTd agent={agent}>{(h) => misorderingSummary(h.misordering)}</BeaconTd>
          </Tr>
        ))}
      </TBody>
    </Table>
  );
}
