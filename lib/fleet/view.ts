import type { Tone } from "@/lib/ui/tone";
import type { FleetStatus } from "@/lib/fleet/health";
import type { FleetAgent } from "@/lib/fleet/fleet";

/**
 * What the console shows of a host's status (#899): its label and tone. Pure, and safe in a
 * client bundle.
 */
export const FLEET_STATUS_LABEL: Record<FleetStatus, string> = {
  silent: "Silent",
  degraded: "Degraded",
  no_beacon: "No health data",
  healthy: "Healthy",
};

export const FLEET_STATUS_TONE: Record<FleetStatus, Tone> = {
  silent: "danger",
  degraded: "warning",
  no_beacon: "neutral",
  healthy: "success",
};

/** The statuses in the order an overview counts them: what needs a person first. */
export const FLEET_STATUS_ORDER: FleetStatus[] = ["silent", "degraded", "no_beacon", "healthy"];

/** How many hosts are in each status. */
export function countByStatus(agents: { status: FleetStatus }[]): Record<FleetStatus, number> {
  const counts: Record<FleetStatus, number> = { silent: 0, degraded: 0, no_beacon: 0, healthy: 0 };
  for (const agent of agents) counts[agent.status] += 1;
  return counts;
}

type Health = NonNullable<FleetAgent["health"]>;

/** A loss counter that moved on a host, named, with the view of the fleet page that details it. */
export type HostSignal = { label: string; count: number; view: FleetView };

/**
 * The real losses of a host's last beacon, for the hosts table: only what moved, so a quiet host
 * shows nothing. Counters that are not a loss (evictions after exit, repeats held back, command
 * lines recovered from the creation record) stay in the detailed views.
 */
export function hostSignals(health: Health): HostSignal[] {
  const signals: HostSignal[] = [
    { label: "spool dropped", count: health.spoolDropped, view: "pipeline" },
    { label: "enrichment dropped", count: health.enrichDropped, view: "pipeline" },
    { label: "alerts not written", count: health.alertsDropped, view: "pipeline" },
    { label: "rarity lost", count: health.rarityUnapplied, view: "pipeline" },
    { label: "watchdog restarts", count: health.watchdogRestarts, view: "pipeline" },
    { label: "tamper events", count: health.tamperEvents, view: "pipeline" },
    { label: "eBPF events lost", count: health.ringLoss.dropped, view: "sensors" },
    { label: "command lines lost", count: health.etwShedding.cmdlinesLost, view: "sensors" },
    { label: "quarantine marks lost", count: health.etwShedding.marksDropped, view: "sensors" },
    { label: "parent images lost", count: health.parentImageEvictedLive, view: "sensors" },
  ];
  return signals.filter((signal) => signal.count > 0);
}

/** The views of the fleet page: one focused table each, instead of one table of every counter. */
export const FLEET_VIEWS = [
  { key: "hosts", label: "Hosts" },
  { key: "pipeline", label: "Agent pipeline" },
  { key: "sensors", label: "Sensors" },
  { key: "ingest", label: "Ingest" },
  { key: "rings", label: "Content rings" },
] as const;

export type FleetView = (typeof FLEET_VIEWS)[number]["key"];

/** The view a `?view=` value names; anything else, or nothing, is the hosts. */
export function fleetView(param: string | string[] | undefined): FleetView {
  return FLEET_VIEWS.find((view) => view.key === param)?.key ?? "hosts";
}

/** The fleet page's address for a view; the hosts view is the bare page, as notifications link to it. */
export function fleetViewHref(view: FleetView): string {
  return view === "hosts" ? "/console/ops" : `/console/ops?view=${view}`;
}
