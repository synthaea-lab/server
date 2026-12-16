import { describe, expect, it } from "vitest";
import { MAX_STORABLE_COUNTER, beaconTime, parseHeartbeatBody } from "@/lib/ingest/health-beacon";
import {
  LOSS_WINDOW_MS,
  SILENCE_THRESHOLD_MS,
  fleetStatus,
  etwSheddingSummary,
  correlatorSheddingSummary,
  misorderingSummary,
  ringLossSummary,
  iocFeedSummary,
  nextLossObservedAt,
  sensorsOf,
  type EtwShedding,
} from "@/lib/fleet/health";

const beacon = (over: Record<string, unknown> = {}) => ({
  timestamp_ns: 1_790_000_000_000_000_000,
  agent_version: "0.1.0",
  sensors: [{ name: "linux-ebpf", pulse_count: 10, silent: false }],
  spool_bytes: 0,
  spool_dropped: 0,
  enrich_dropped: 0,
  ...over,
});

describe("parseHeartbeatBody", () => {
  it("reads the beacon the agent posts inside { agent_id, beacon }", () => {
    const parsed = parseHeartbeatBody({ agent_id: "a1", beacon: beacon() });
    expect(parsed?.sensors[0].name).toBe("linux-ebpf");
    expect(parsed && beaconTime(parsed).toISOString()).toBe("2026-09-21T14:13:20.000Z");
  });

  it("reads the rarity evidence counters, and counts them as zero for an agent that predates them", () => {
    const withCounters = parseHeartbeatBody({
      beacon: beacon({ rarity_applied: 7, rarity_withheld: 11, rarity_unapplied: 2 }),
    });
    expect([withCounters?.rarity_applied, withCounters?.rarity_withheld, withCounters?.rarity_unapplied]).toEqual([7, 11, 2]);

    // `beacon()` carries none: an older agent's beacon must still be stored, as zeros.
    const old = parseHeartbeatBody({ beacon: beacon() });
    expect([old?.rarity_applied, old?.rarity_withheld, old?.rarity_unapplied]).toEqual([0, 0, 0]);
  });

  it("reads the watchdog, tamper and eviction counters, and counts them as zero for an agent that predates them (#863)", () => {
    const withCounters = parseHeartbeatBody({
      beacon: beacon({
        watchdog_restarts: 3,
        tamper_events: 5,
        parent_image_evicted_live: 13,
        parent_image_evicted_dead: 209000,
      }),
    });
    expect([
      withCounters?.watchdog_restarts,
      withCounters?.tamper_events,
      withCounters?.parent_image_evicted_live,
      withCounters?.parent_image_evicted_dead,
    ]).toEqual([3, 5, 13, 209000]);

    const old = parseHeartbeatBody({ beacon: beacon() });
    expect([old?.watchdog_restarts, old?.tamper_events, old?.parent_image_evicted_live, old?.parent_image_evicted_dead]).toEqual([0, 0, 0, 0]);
  });

  it("reads the IOC engine counters, and counts them as zero for an agent that predates them (#60)", () => {
    const withCounters = parseHeartbeatBody({
      beacon: beacon({ ioc_indicators: 12000, ioc_findings: 4, ioc_cooled_down: 31 }),
    });
    expect([withCounters?.ioc_indicators, withCounters?.ioc_findings, withCounters?.ioc_cooled_down]).toEqual([12000, 4, 31]);

    const old = parseHeartbeatBody({ beacon: beacon() });
    expect([old?.ioc_indicators, old?.ioc_findings, old?.ioc_cooled_down]).toEqual([0, 0, 0]);
  });

  it("reads the own-traffic IOC skips, and counts them as zero for an agent that predates them (#1061)", () => {
    const withSkips = parseHeartbeatBody({ beacon: beacon({ ioc_own_skipped: 6, ioc_sibling_skipped: 2 }) });
    expect([withSkips?.ioc_own_skipped, withSkips?.ioc_sibling_skipped]).toEqual([6, 2]);

    const old = parseHeartbeatBody({ beacon: beacon() });
    expect([old?.ioc_own_skipped, old?.ioc_sibling_skipped]).toEqual([0, 0]);
  });

  it("reads the alerts not written to the audit trail, and counts them as zero for an agent that predates them (#91)", () => {
    expect(parseHeartbeatBody({ beacon: beacon({ alerts_dropped: 8 }) })?.alerts_dropped).toBe(8);
    expect(parseHeartbeatBody({ beacon: beacon() })?.alerts_dropped).toBe(0);
  });

  it("reads what the ETW caches shed, and counts it as zero for an agent that predates it (#91)", () => {
    const withShedding = parseHeartbeatBody({
      beacon: beacon({
        etw_pid_cache_evicted: 40,
        etw_silo_evicted: 2,
        etw_marks_dropped: 1,
        etw_quarantine_unremembered: 7,
      }),
    });
    expect([
      withShedding?.etw_pid_cache_evicted,
      withShedding?.etw_silo_evicted,
      withShedding?.etw_marks_dropped,
      withShedding?.etw_quarantine_unremembered,
    ]).toEqual([40, 2, 1, 7]);

    const old = parseHeartbeatBody({ beacon: beacon() });
    expect([
      old?.etw_pid_cache_evicted,
      old?.etw_silo_evicted,
      old?.etw_marks_dropped,
      old?.etw_quarantine_unremembered,
    ]).toEqual([0, 0, 0, 0]);
  });

  it("reads what the eBPF rings lost, and counts it as zero for an agent that predates it (#95)", () => {
    const withLoss = parseHeartbeatBody({ beacon: beacon({ ring_dropped: 1000, exec_ring_dropped: 3 }) });
    expect([withLoss?.ring_dropped, withLoss?.exec_ring_dropped]).toEqual([1000, 3]);

    const old = parseHeartbeatBody({ beacon: beacon() });
    expect([old?.ring_dropped, old?.exec_ring_dropped]).toEqual([0, 0]);
  });

  it("reads what the reordering stage could not order, and counts it as zero for an agent that predates it", () => {
    const misordered = parseHeartbeatBody({ beacon: beacon({ reorder_late: 31, reorder_forced: 32 }) });
    expect([misordered?.reorder_late, misordered?.reorder_forced]).toEqual([31, 32]);

    const old = parseHeartbeatBody({ beacon: beacon() });
    expect([old?.reorder_late, old?.reorder_forced]).toEqual([0, 0]);
  });

  it("reads what became of the command lines the ETW sensor could not read, and counts it as zero for an agent that predates it", () => {
    const withCmdlines = parseHeartbeatBody({
      beacon: beacon({ etw_cmdlines_from_creation: 28, etw_cmdlines_lost: 29, etw_creation_cmdlines_shed: 30 }),
    });
    expect([
      withCmdlines?.etw_cmdlines_from_creation,
      withCmdlines?.etw_cmdlines_lost,
      withCmdlines?.etw_creation_cmdlines_shed,
    ]).toEqual([28, 29, 30]);

    const old = parseHeartbeatBody({ beacon: beacon() });
    expect([old?.etw_cmdlines_from_creation, old?.etw_cmdlines_lost, old?.etw_creation_cmdlines_shed]).toEqual([
      0, 0, 0,
    ]);
  });

  it("reads what the correlator shed, and counts it as zero for an agent that predates it (agent#354)", () => {
    const fields = [
      "web_shell_pending_overflow",
      "web_shell_requests_evicted",
      "web_shell_late_window_expired",
      "udp_send_repeats_suppressed",
      "udp_send_flows_evicted",
    ] as const;
    const shed = parseHeartbeatBody({
      beacon: beacon(Object.fromEntries(fields.map((field, i) => [field, 41 + i]))),
    });
    expect(fields.map((field) => shed?.[field])).toEqual([41, 42, 43, 44, 45]);

    const old = parseHeartbeatBody({ beacon: beacon() });
    expect(fields.map((field) => old?.[field])).toEqual([0, 0, 0, 0, 0]);
  });

  it("returns null for a body with no usable beacon instead of throwing", () => {
    for (const body of [null, "x", 7, {}, { beacon: null }, { beacon: { timestamp_ns: 1 } }]) {
      expect(parseHeartbeatBody(body)).toBeNull();
    }
  });

  it("refuses a beacon that would store unbounded or nonsensical data", () => {
    const many = Array.from({ length: 65 }, (_, i) => ({ name: `s${i}`, pulse_count: 0, silent: false }));
    expect(parseHeartbeatBody({ beacon: beacon({ sensors: many }) })).toBeNull();
    expect(parseHeartbeatBody({ beacon: beacon({ spool_bytes: -1 }) })).toBeNull();
    expect(parseHeartbeatBody({ beacon: beacon({ enrich_dropped: 1.5 }) })).toBeNull();
    expect(parseHeartbeatBody({ beacon: beacon({ rarity_applied: -1 }) })).toBeNull();
    expect(parseHeartbeatBody({ beacon: beacon({ rarity_withheld: 0.5 }) })).toBeNull();
    expect(parseHeartbeatBody({ beacon: beacon({ rarity_unapplied: "3" }) })).toBeNull();
    for (const field of ["watchdog_restarts", "tamper_events", "parent_image_evicted_live", "parent_image_evicted_dead", "ioc_indicators", "ioc_findings", "ioc_cooled_down", "ioc_own_skipped", "ioc_sibling_skipped", "alerts_dropped", "etw_pid_cache_evicted", "etw_silo_evicted", "etw_marks_dropped", "etw_quarantine_unremembered", "ring_dropped", "exec_ring_dropped", "etw_cmdlines_from_creation", "etw_cmdlines_lost", "etw_creation_cmdlines_shed", "web_shell_pending_overflow", "web_shell_requests_evicted", "web_shell_late_window_expired", "udp_send_repeats_suppressed", "udp_send_flows_evicted"]) {
      expect(parseHeartbeatBody({ beacon: beacon({ [field]: -1 }) }), `${field} -1`).toBeNull();
      expect(parseHeartbeatBody({ beacon: beacon({ [field]: 0.5 }) }), `${field} 0.5`).toBeNull();
      expect(parseHeartbeatBody({ beacon: beacon({ [field]: "3" }) }), `${field} "3"`).toBeNull();
    }
    expect(parseHeartbeatBody({ beacon: beacon({ agent_version: "v".repeat(129) }) })).toBeNull();
  });

  it("saturates a counter that would overflow a Postgres BIGINT at the largest storable value", () => {
    const parsed = parseHeartbeatBody({ beacon: beacon({ spool_dropped: 2 ** 63, watchdog_restarts: 2 ** 64 }) });
    expect([parsed?.spool_dropped, parsed?.watchdog_restarts]).toEqual([MAX_STORABLE_COUNTER, MAX_STORABLE_COUNTER]);
    expect(BigInt(MAX_STORABLE_COUNTER)).toBe(BigInt("9223372036854774784")); // 2^63 − 1024
  });

  it("keeps a counter at the largest storable value, and a nanosecond timestamp, unchanged", () => {
    const parsed = parseHeartbeatBody({ beacon: beacon({ spool_dropped: MAX_STORABLE_COUNTER }) });
    expect(parsed?.spool_dropped).toBe(MAX_STORABLE_COUNTER);
    expect(parsed?.timestamp_ns).toBe(1_790_000_000_000_000_000);
  });
});

describe("fleetStatus", () => {
  const now = new Date("2026-10-01T12:00:00Z");
  const seen = (msAgo: number) => {
    const at = new Date(now.getTime() - msAgo);
    return { lastSeen: at, createdAt: at };
  };
  const sensor = (silent: boolean) => ({ name: "linux-ebpf", pulse_count: 1, silent });

  it("calls an agent with a silent sensor degraded, not healthy", () => {
    expect(fleetStatus(seen(1000), { sensors: [sensor(false), sensor(true)] }, now)).toBe("degraded");
    expect(fleetStatus(seen(1000), { sensors: [sensor(false)] }, now)).toBe("healthy");
  });

  it("calls an agent that stopped heartbeating silent even if its last beacon looked fine", () => {
    expect(fleetStatus(seen(SILENCE_THRESHOLD_MS + 1), { sensors: [sensor(false)] }, now)).toBe("silent");
    expect(fleetStatus(seen(SILENCE_THRESHOLD_MS), { sensors: [sensor(false)] }, now)).toBe("healthy");
  });

  it("counts the silence of an agent that never sent a heartbeat from its enrollment", () => {
    const enrolled = (msAgo: number) => ({ lastSeen: null, createdAt: new Date(now.getTime() - msAgo) });
    expect(fleetStatus(enrolled(1000), null, now)).toBe("no_beacon");
    expect(fleetStatus(enrolled(SILENCE_THRESHOLD_MS + 1), null, now)).toBe("silent");
  });

  it("separates an agent that never sent a beacon from a healthy one", () => {
    expect(fleetStatus(seen(1000), null, now)).toBe("no_beacon");
  });
});

describe("fleetStatus and recent telemetry loss (#83)", () => {
  const now = new Date("2026-10-01T12:00:00Z");
  const recently = new Date(now.getTime() - 1000);
  const seen = { lastSeen: recently, createdAt: recently };
  const ok = [{ name: "linux-ebpf", pulse_count: 1, silent: false }];
  const lostAgo = (ms: number) => new Date(now.getTime() - ms);

  it("calls a host degraded while it lost telemetry within the window, and healthy after", () => {
    expect(fleetStatus(seen, { sensors: ok, lossObservedAt: lostAgo(1000) }, now)).toBe("degraded");
    expect(fleetStatus(seen, { sensors: ok, lossObservedAt: lostAgo(LOSS_WINDOW_MS - 1) }, now)).toBe("degraded");
    expect(fleetStatus(seen, { sensors: ok, lossObservedAt: lostAgo(LOSS_WINDOW_MS) }, now)).toBe("healthy");
  });

  it("leaves a host that never lost anything, or whose beacon has no loss field, healthy", () => {
    expect(fleetStatus(seen, { sensors: ok, lossObservedAt: null }, now)).toBe("healthy");
    expect(fleetStatus(seen, { sensors: ok }, now)).toBe("healthy");
  });

  it("keeps silent and no_beacon ahead of loss, and loss does not hide a silent sensor", () => {
    const long = new Date(now.getTime() - SILENCE_THRESHOLD_MS - 1);
    const stale = { lastSeen: long, createdAt: long };
    expect(fleetStatus(stale, { sensors: ok, lossObservedAt: lostAgo(1000) }, now)).toBe("silent");
    expect(fleetStatus(seen, null, now)).toBe("no_beacon");
    expect(
      fleetStatus(seen, { sensors: [{ name: "s", pulse_count: 1, silent: true }], lossObservedAt: null }, now)
    ).toBe("degraded");
  });
});

describe("nextLossObservedAt (#83)", () => {
  const T0 = 1_790_000_000_000_000_000;
  const beacon = (over: Record<string, number> = {}) => ({
    timestamp_ns: T0 + 30_000_000_000,
    spool_dropped: 0,
    enrich_dropped: 0,
    etw_marks_dropped: 0,
    etw_cmdlines_lost: 0,
    ring_dropped: 0,
    ...over,
  });
  const stored = (over: Record<string, unknown> = {}) => ({
    beaconAt: new Date(T0 / 1_000_000),
    spoolDropped: BigInt(0),
    enrichDropped: BigInt(0),
    etwMarksDropped: BigInt(0),
    etwCmdlinesLost: BigInt(0),
    ringDropped: BigInt(0),
    lossObservedAt: null as Date | null,
    ...over,
  });
  const received = new Date("2026-10-01T12:00:00Z");
  const earlier = new Date("2026-10-01T11:00:00Z");

  it("never counts the first beacon of an agent as loss, whatever its counters say", () => {
    expect(nextLossObservedAt(null, beacon({ spool_dropped: 5, enrich_dropped: 9 }), received)).toEqual({
      stale: false,
      lossObservedAt: null,
    });
  });

  it("stamps the receive time when the spool or enrichment loss counter rose", () => {
    expect(nextLossObservedAt(stored(), beacon({ spool_dropped: 1 }), received).lossObservedAt).toEqual(received);
    expect(nextLossObservedAt(stored(), beacon({ enrich_dropped: 3 }), received).lossObservedAt).toEqual(received);
    // One counter falling does not cancel the other rising.
    expect(
      nextLossObservedAt(stored({ spoolDropped: BigInt(9) }), beacon({ spool_dropped: 0, enrich_dropped: 2 }), received)
        .lossObservedAt
    ).toEqual(received);
  });

  it("stamps the receive time when lost quarantine marks rose, and not when they fell on a restart", () => {
    expect(nextLossObservedAt(stored(), beacon({ etw_marks_dropped: 1 }), received).lossObservedAt).toEqual(received);
    const restarted = nextLossObservedAt(
      stored({ etwMarksDropped: BigInt(12), lossObservedAt: earlier }),
      beacon({ etw_marks_dropped: 0 }),
      received
    );
    expect(restarted.lossObservedAt).toEqual(earlier);
  });

  it("stamps the receive time when lost command lines rose, and not when they fell on a restart", () => {
    expect(nextLossObservedAt(stored(), beacon({ etw_cmdlines_lost: 1 }), received).lossObservedAt).toEqual(received);
    const restarted = nextLossObservedAt(
      stored({ etwCmdlinesLost: BigInt(12), lossObservedAt: earlier }),
      beacon({ etw_cmdlines_lost: 0 }),
      received
    );
    expect(restarted.lossObservedAt).toEqual(earlier);
  });

  it("stamps the receive time when the eBPF rings lost events, and not when the count fell on a restart (#95)", () => {
    expect(nextLossObservedAt(stored(), beacon({ ring_dropped: 1000 }), received).lossObservedAt).toEqual(received);
    const restarted = nextLossObservedAt(
      stored({ ringDropped: BigInt(1000), lossObservedAt: earlier }),
      beacon({ ring_dropped: 0 }),
      received
    );
    expect(restarted.lossObservedAt).toEqual(earlier);
  });

  it("keeps what it had when nothing rose, including after an agent restart reset the counters", () => {
    expect(nextLossObservedAt(stored({ lossObservedAt: earlier }), beacon(), received).lossObservedAt).toEqual(earlier);
    const restarted = nextLossObservedAt(
      stored({ spoolDropped: BigInt(4096), enrichDropped: BigInt(7560), lossObservedAt: earlier }),
      beacon({ spool_dropped: 0, enrich_dropped: 0 }),
      received
    );
    expect(restarted).toEqual({ stale: false, lossObservedAt: earlier });
    expect(nextLossObservedAt(stored(), beacon(), received).lossObservedAt).toBeNull();
  });

  it("flags a beacon older than the stored one, so its lower counters are not stored", () => {
    expect(nextLossObservedAt(stored(), beacon({ timestamp_ns: T0 - 1_000_000_000 }), received).stale).toBe(true);
    // The same instant is a replay or a coarse clock, not an older beacon: same counters, no loss.
    expect(nextLossObservedAt(stored(), beacon({ timestamp_ns: T0 }), received).stale).toBe(false);
    expect(nextLossObservedAt(stored(), beacon({ timestamp_ns: T0 + 1_000_000 }), received).stale).toBe(false);
  });
});

describe("sensorsOf", () => {
  it("keeps well-formed sensors and drops the rest of a row written by another version", () => {
    expect(
      sensorsOf([{ name: "a", pulse_count: 3, silent: true }, { name: 5 }, null, "x"])
    ).toEqual([{ name: "a", pulse_count: 3, silent: true }]);
    expect(sensorsOf("not an array")).toEqual([]);
  });
});

describe("iocFeedSummary", () => {
  const ioc = (iocIndicators: number, iocFindings: number, iocCooledDown: number) => ({ iocIndicators, iocFindings, iocCooledDown });

  it("says no feed when no indicator is in force, whatever else the agent counted", () => {
    expect(iocFeedSummary(ioc(0, 0, 0))).toBe("no feed");
    // An unloaded feed leaves the cumulative counters behind: still no feed.
    expect(iocFeedSummary(ioc(0, 4, 31))).toBe("no feed");
  });

  it("tells a feed with no match from a feed that matched", () => {
    expect(iocFeedSummary(ioc(12000, 0, 0))).toBe("12000 indicators, 0 findings");
    expect(iocFeedSummary(ioc(12000, 4, 0))).toBe("12000 indicators, 4 findings");
  });

  it("adds the repeats the cooldown held back only when there were some", () => {
    expect(iocFeedSummary(ioc(3, 3, 26))).toBe("3 indicators, 3 findings, 26 repeats held back");
  });
});

describe("ringLossSummary (#95)", () => {
  it("says none when the rings lost nothing, as on every host that is not Linux", () => {
    expect(ringLossSummary({ dropped: 0, execDropped: 0 })).toBe("none");
  });

  it("gives the total, and the process starts among it when the exec ring lost any", () => {
    expect(ringLossSummary({ dropped: 1000, execDropped: 0 })).toBe("1000");
    expect(ringLossSummary({ dropped: 1000, execDropped: 3 })).toBe("1000 (3 process starts)");
  });
});

describe("correlatorSheddingSummary", () => {
  const shed = (over: Partial<Parameters<typeof correlatorSheddingSummary>[0]> = {}) => ({
    webShellPendingOverflow: 0,
    webShellRequestsEvicted: 0,
    webShellLateWindowExpired: 0,
    udpSendRepeatsSuppressed: 0,
    udpSendFlowsEvicted: 0,
    ...over,
  });

  it("says none when the correlator shed nothing", () => {
    expect(correlatorSheddingSummary(shed())).toBe("none");
  });

  it("names only what moved", () => {
    expect(correlatorSheddingSummary(shed({ udpSendRepeatsSuppressed: 999 }))).toBe("999 UDP repeats suppressed");
    expect(correlatorSheddingSummary(shed({ webShellPendingOverflow: 3, webShellLateWindowExpired: 5, udpSendFlowsEvicted: 1 }))).toBe(
      "3 web shells alerted without a request, 5 web shells with no request in time, 1 UDP flows evicted"
    );
  });
});

describe("misorderingSummary", () => {
  it("says none when every event was delivered in order, as on every host that is not Linux", () => {
    expect(misorderingSummary({ late: 0, forced: 0 })).toBe("none");
  });

  it("names only what moved", () => {
    expect(misorderingSummary({ late: 31, forced: 0 })).toBe("31 late");
    expect(misorderingSummary({ late: 31, forced: 32 })).toBe("31 late, 32 forced out");
  });
});

describe("etwSheddingSummary", () => {
  const shed = (
    marksDropped: number,
    pidCacheEvicted: number,
    siloEvicted: number,
    quarantineUnremembered: number,
    cmdlines: Partial<Pick<EtwShedding, "cmdlinesFromCreation" | "cmdlinesLost" | "creationCmdlinesShed">> = {}
  ): EtwShedding => ({
    marksDropped,
    pidCacheEvicted,
    siloEvicted,
    quarantineUnremembered,
    cmdlinesFromCreation: 0,
    cmdlinesLost: 0,
    creationCmdlinesShed: 0,
    ...cmdlines,
  });

  it("says none when nothing was shed, as on every host that is not Windows", () => {
    expect(etwSheddingSummary(shed(0, 0, 0, 0))).toBe("none");
  });

  it("names only the counters that moved, the lost quarantine marks first", () => {
    expect(etwSheddingSummary(shed(0, 40, 0, 0))).toBe("40 pid-cache evictions");
    expect(etwSheddingSummary(shed(1, 40, 2, 7))).toBe(
      "1 quarantine marks lost, 40 pid-cache evictions, 2 silo evictions, 7 quarantines not deduplicated"
    );
  });

  it("names the lost command lines right after the lost quarantine marks, and the rescued ones last", () => {
    expect(etwSheddingSummary(shed(0, 0, 0, 0, { cmdlinesFromCreation: 28 }))).toBe(
      "28 command lines from the creation record"
    );
    expect(
      etwSheddingSummary(shed(1, 40, 0, 0, { cmdlinesFromCreation: 28, cmdlinesLost: 29, creationCmdlinesShed: 30 }))
    ).toBe(
      "1 quarantine marks lost, 29 command lines lost, 40 pid-cache evictions, 28 command lines from the creation record, 30 creation records shed"
    );
  });
});
