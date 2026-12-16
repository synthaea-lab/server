import { and, eq } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { agentHealth, agents } from "@/lib/db/schema";
import {
  fleetStatus,
  lostRecently,
  sensorsOf,
  type CorrelatorShedding,
  type EtwShedding,
  type Misordering,
  type RingLoss,
  type FleetStatus,
  type SensorState,
} from "@/lib/fleet/health";
import { byLastContact } from "@/lib/fleet/silence";

export type FleetAgent = {
  id: string;
  hostname: string | null;
  ring: string;
  version: string | null;
  /** The last heartbeat; null for an agent that has never sent one. */
  lastSeen: string | null;
  enrolledAt: string;
  status: FleetStatus;
  /** Only for an agent that has sent a beacon. */
  health: {
    beaconAt: string;
    agentVersion: string;
    spoolBytes: number;
    spoolDropped: number;
    enrichDropped: number;
    /** When a loss counter last rose between two beacons (server clock); null if never seen. */
    lossObservedAt: string | null;
    /** Within the window that makes the host `degraded` for telemetry loss. */
    recentLoss: boolean;
    /** Rarity evidence applied, withheld and lost since the agent started. */
    rarityApplied: number;
    rarityWithheld: number;
    rarityUnapplied: number;
    /** Watchdog restarts of the agent since the watchdog started; 0 without a watchdog (#863). */
    watchdogRestarts: number;
    /** Tamper-class alerts since the agent started, plus the watchdog's own events. */
    tamperEvents: number;
    /** Parent-image cache entries dropped while their process was alive (the loss), and after it exited. */
    parentImageEvictedLive: number;
    parentImageEvictedDead: number;
    /** On-device IOC engine (#60): indicators in force (a gauge, 0 with no feed), findings raised, repeats held back by the cooldown. */
    iocIndicators: number;
    iocFindings: number;
    iocCooledDown: number;
    /** Alerts that could not be written to `alerts.ndjson` since the agent started (#91). */
    alertsDropped: number;
    /** What the Windows ETW sensor's caches shed, and the command lines it could not read, since it started; zeros elsewhere (#91). */
    etwShedding: EtwShedding;
    /** What the correlator's bounded web-shell pairing and UDP flow gate shed since the agent started (agent#354). */
    correlatorShedding: CorrelatorShedding;
    /** What the Linux eBPF probes lost to a full ring since the agent started; zeros elsewhere (#95). */
    ringLoss: RingLoss;
    /** Events the Linux agent judged out of timestamp order since it started; zeros elsewhere. */
    misordering: Misordering;
    sensors: SensorState[];
  } | null;
};

/** The most agents one dashboard page lists. */
export const FLEET_PAGE_SIZE = 500;

type Agent = typeof agents.$inferSelect;
type AgentHealth = typeof agentHealth.$inferSelect;
type AgentWithHealth = { agent: Agent; health: AgentHealth | null };

/** Agents with their stored beacon, null for an agent that never sent one. */
function agentsWithHealth(db: Executor) {
  return db.select({ agent: agents, health: agentHealth }).from(agents).leftJoin(agentHealth, eq(agentHealth.agentId, agents.id));
}

/** A tenant's agents with their latest health, worst status first. */
export async function loadFleet(db: Executor, tenantId: string, now: Date = new Date()): Promise<FleetAgent[]> {
  const rows = await agentsWithHealth(db)
    .where(eq(agents.tenantId, tenantId))
    .orderBy(byLastContact)
    .limit(FLEET_PAGE_SIZE);
  const order: Record<FleetStatus, number> = { silent: 0, degraded: 1, no_beacon: 2, healthy: 3 };
  return rows.map((row) => fleetAgentOf(row, now)).sort((x, y) => order[x.status] - order[y.status]);
}

/** One agent of the tenant with its latest health, or null when the tenant has no such agent. */
export async function loadFleetAgent(db: Executor, tenantId: string, agentId: string, now: Date = new Date()): Promise<FleetAgent | null> {
  const [row] = await agentsWithHealth(db)
    .where(and(eq(agents.id, agentId), eq(agents.tenantId, tenantId)))
    .limit(1);
  return row ? fleetAgentOf(row, now) : null;
}

function fleetAgentOf({ agent, health }: AgentWithHealth, now: Date): FleetAgent {
  const sensors = health ? sensorsOf(health.sensors) : [];
  return {
    id: agent.id,
    hostname: agent.hostname,
    ring: agent.ring,
    version: agent.version,
    lastSeen: agent.lastSeen?.toISOString() ?? null,
    enrolledAt: agent.createdAt.toISOString(),
    status: fleetStatus(agent, health ? { sensors, lossObservedAt: health.lossObservedAt } : null, now),
    health: health && healthView(health, sensors, now),
  };
}

/** An agent's stored beacon as the fleet view shows it: counters as numbers, times as ISO strings. */
function healthView(health: AgentHealth, sensors: SensorState[], now: Date): NonNullable<FleetAgent["health"]> {
  return {
    beaconAt: health.beaconAt.toISOString(),
    agentVersion: health.agentVersion,
    spoolBytes: Number(health.spoolBytes),
    spoolDropped: Number(health.spoolDropped),
    enrichDropped: Number(health.enrichDropped),
    lossObservedAt: health.lossObservedAt?.toISOString() ?? null,
    recentLoss: lostRecently(health.lossObservedAt, now),
    rarityApplied: Number(health.rarityApplied),
    rarityWithheld: Number(health.rarityWithheld),
    rarityUnapplied: Number(health.rarityUnapplied),
    watchdogRestarts: Number(health.watchdogRestarts),
    tamperEvents: Number(health.tamperEvents),
    parentImageEvictedLive: Number(health.parentImageEvictedLive),
    parentImageEvictedDead: Number(health.parentImageEvictedDead),
    iocIndicators: Number(health.iocIndicators),
    iocFindings: Number(health.iocFindings),
    iocCooledDown: Number(health.iocCooledDown),
    alertsDropped: Number(health.alertsDropped),
    etwShedding: {
      pidCacheEvicted: Number(health.etwPidCacheEvicted),
      siloEvicted: Number(health.etwSiloEvicted),
      marksDropped: Number(health.etwMarksDropped),
      quarantineUnremembered: Number(health.etwQuarantineUnremembered),
      cmdlinesFromCreation: Number(health.etwCmdlinesFromCreation),
      cmdlinesLost: Number(health.etwCmdlinesLost),
      creationCmdlinesShed: Number(health.etwCreationCmdlinesShed),
    },
    correlatorShedding: {
      webShellPendingOverflow: Number(health.webShellPendingOverflow),
      webShellRequestsEvicted: Number(health.webShellRequestsEvicted),
      webShellLateWindowExpired: Number(health.webShellLateWindowExpired),
      udpSendRepeatsSuppressed: Number(health.udpSendRepeatsSuppressed),
      udpSendFlowsEvicted: Number(health.udpSendFlowsEvicted),
    },
    ringLoss: {
      dropped: Number(health.ringDropped),
      execDropped: Number(health.execRingDropped),
    },
    misordering: {
      late: Number(health.reorderLate),
      forced: Number(health.reorderForced),
    },
    sensors,
  };
}
