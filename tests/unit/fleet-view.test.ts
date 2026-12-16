import { describe, expect, it } from "vitest";
import type { FleetAgent } from "@/lib/fleet/fleet";
import { countByStatus, fleetView, fleetViewHref, hostSignals } from "@/lib/fleet/view";

type Health = NonNullable<FleetAgent["health"]>;

const QUIET: Health = {
  beaconAt: "2026-11-30T10:00:00Z",
  agentVersion: "0.0.2",
  spoolBytes: 4096,
  spoolDropped: 0,
  enrichDropped: 0,
  lossObservedAt: null,
  recentLoss: false,
  rarityApplied: 12,
  rarityWithheld: 3,
  rarityUnapplied: 0,
  watchdogRestarts: 0,
  tamperEvents: 0,
  parentImageEvictedLive: 0,
  parentImageEvictedDead: 900,
  iocIndicators: 40,
  iocFindings: 0,
  iocCooledDown: 7,
  alertsDropped: 0,
  etwShedding: {
    pidCacheEvicted: 5,
    siloEvicted: 0,
    marksDropped: 0,
    quarantineUnremembered: 0,
    cmdlinesFromCreation: 30,
    cmdlinesLost: 0,
    creationCmdlinesShed: 0,
  },
  correlatorShedding: {
    webShellPendingOverflow: 0,
    webShellRequestsEvicted: 0,
    webShellLateWindowExpired: 0,
    udpSendRepeatsSuppressed: 0,
    udpSendFlowsEvicted: 0,
  },
  ringLoss: { dropped: 0, execDropped: 0 },
  misordering: { late: 0, forced: 0 },
  sensors: [],
};

describe("hostSignals", () => {
  it("says nothing for a host whose counters show no loss, even when other counters moved", () => {
    expect(hostSignals(QUIET)).toEqual([]);
  });
  it("names each loss that moved, with the view that details it", () => {
    const lossy = { ...QUIET, spoolDropped: 3, tamperEvents: 1, ringLoss: { dropped: 1000, execDropped: 3 } };
    expect(hostSignals(lossy)).toEqual([
      { label: "spool dropped", count: 3, view: "pipeline" },
      { label: "tamper events", count: 1, view: "pipeline" },
      { label: "eBPF events lost", count: 1000, view: "sensors" },
    ]);
  });
});

describe("fleetView", () => {
  it("opens on the hosts, and names each other view", () => {
    expect(fleetView(undefined)).toBe("hosts");
    expect(fleetView("sensors")).toBe("sensors");
    expect(fleetView("bogus")).toBe("hosts");
  });
  it("keeps the bare page for the hosts view", () => {
    expect(fleetViewHref("hosts")).toBe("/console/hosts");
    expect(fleetViewHref("sensors")).toBe("/console/hosts?view=sensors");
  });
});

describe("countByStatus", () => {
  it("counts every status, zero included", () => {
    expect(countByStatus([{ status: "silent" }, { status: "healthy" }, { status: "healthy" }])).toEqual({
      silent: 1,
      degraded: 0,
      no_beacon: 0,
      healthy: 2,
    });
  });
});
