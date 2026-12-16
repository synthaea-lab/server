import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { agentHealth, agents } from "@/lib/db/schema";
import { cleanDatabase, createTestTenant, createTestAgent } from "../helpers/db";
import { createMtlsHeaders, createTenantHeaders } from "../helpers/http";
import { POST as heartbeat } from "@/app/api/ingest/heartbeat/route";
import { GET as fleet } from "@/app/api/ops/fleet/route";

const SECRET = "integration-proxy-secret";

const beacon = (over: Record<string, unknown> = {}) => ({
  timestamp_ns: Date.now() * 1_000_000,
  agent_version: "0.1.0",
  sensors: [{ name: "linux-ebpf", pulse_count: 10, silent: false }],
  spool_bytes: 100,
  spool_dropped: 2,
  enrich_dropped: 3,
  ...over,
});

const beat = (enrollmentId: string, body?: unknown) =>
  heartbeat(
    new NextRequest("http://localhost/api/ingest/heartbeat", {
      method: "POST",
      headers: { ...createMtlsHeaders(enrollmentId), "X-Proxy-Secret": SECRET },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  );

const getFleet = async (tenantId: string) =>
  (
    await (
      await fleet(
        new NextRequest("http://localhost/api/ops/fleet", { headers: createTenantHeaders(tenantId) })
      )
    ).json()
  ).agents as {
    id: string;
    status: string;
    health: {
      spoolDropped: number;
      lossObservedAt: string | null;
      rarityApplied: number;
      rarityWithheld: number;
      rarityUnapplied: number;
      watchdogRestarts: number;
      tamperEvents: number;
      parentImageEvictedLive: number;
      parentImageEvictedDead: number;
      alertsDropped: number;
      etwShedding: {
        pidCacheEvicted: number;
        siloEvicted: number;
        marksDropped: number;
        quarantineUnremembered: number;
        cmdlinesFromCreation: number;
        cmdlinesLost: number;
        creationCmdlinesShed: number;
      };
      correlatorShedding: {
        webShellPendingOverflow: number;
        webShellRequestsEvicted: number;
        webShellLateWindowExpired: number;
        udpSendRepeatsSuppressed: number;
        udpSendFlowsEvicted: number;
      };
      ringLoss: { dropped: number; execDropped: number };
      misordering: { late: number; forced: number };
      sensors: unknown[];
    } | null;
  }[];

describe("fleet health against a real database (issue #83)", () => {
  beforeEach(async () => {
    process.env.NGINX_PROXY_SECRET = SECRET;
    await cleanDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
  });

  it("keeps the latest beacon per agent, overwriting rather than accumulating", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id, "agent-h1");
    // The second counter is lower on purpose: a rising loss counter is recent loss and makes the
    // host degraded (#83), while this test is about the row being overwritten, not summed.
    await beat("agent-h1", { agent_id: agent.id, beacon: beacon({ spool_dropped: 9 }) });
    await beat("agent-h1", { agent_id: agent.id, beacon: beacon({ spool_dropped: 4 }) });

    expect(await db.$count(agentHealth, eq(agentHealth.agentId, agent.id))).toBe(1);
    const [row] = await getFleet(tenant.id);
    expect(row.health?.spoolDropped).toBe(4);
    expect(row.status).toBe("healthy");
  });

  describe("recent telemetry loss (#83)", () => {
    const T0 = Date.now() * 1_000_000;
    const at = (seconds: number, over: Record<string, unknown> = {}) =>
      beacon({ timestamp_ns: T0 + seconds * 1_000_000_000, spool_dropped: 0, enrich_dropped: 0, ...over });

    it("does not degrade a host on its first beacon, even with non-zero counters", async () => {
      const tenant = await createTestTenant();
      await createTestAgent(tenant.id, "agent-l1");
      await beat("agent-l1", { beacon: at(0, { spool_dropped: 4096, enrich_dropped: 7560 }) });

      const [row] = await getFleet(tenant.id);
      expect(row.status).toBe("healthy");
      expect(row.health?.lossObservedAt).toBeNull();
    });

    it("degrades a host when a loss counter rises between two beacons, and says when", async () => {
      const tenant = await createTestTenant();
      await createTestAgent(tenant.id, "agent-l2");
      await beat("agent-l2", { beacon: at(0) });
      expect((await getFleet(tenant.id))[0].status).toBe("healthy");

      await beat("agent-l2", { beacon: at(30, { enrich_dropped: 7560 }) });

      const [row] = await getFleet(tenant.id);
      expect(row.status).toBe("degraded");
      expect(row.health?.lossObservedAt).not.toBeNull();
    });

    it("degrades a host when its eBPF rings lose events between two beacons (#95)", async () => {
      const tenant = await createTestTenant();
      await createTestAgent(tenant.id, "agent-l-ring");
      await beat("agent-l-ring", { beacon: at(0) });
      await beat("agent-l-ring", { beacon: at(30, { ring_dropped: 1000 }) });

      const [row] = await getFleet(tenant.id);
      expect(row.status).toBe("degraded");
      expect(row.health?.lossObservedAt).not.toBeNull();
    });

    it("degrades a host when its ETW sensor loses command lines between two beacons", async () => {
      const tenant = await createTestTenant();
      await createTestAgent(tenant.id, "agent-l-cmdline");
      await beat("agent-l-cmdline", { beacon: at(0) });
      await beat("agent-l-cmdline", { beacon: at(30, { etw_cmdlines_lost: 1 }) });

      const [row] = await getFleet(tenant.id);
      expect(row.status).toBe("degraded");
      expect(row.health?.lossObservedAt).not.toBeNull();
    });

    it("does not degrade a host for command lines rescued from the creation record, nor for creation records shed", async () => {
      const tenant = await createTestTenant();
      await createTestAgent(tenant.id, "agent-l-rescued");
      await beat("agent-l-rescued", { beacon: at(0) });
      await beat("agent-l-rescued", {
        beacon: at(30, { etw_cmdlines_from_creation: 28, etw_creation_cmdlines_shed: 30 }),
      });

      const [row] = await getFleet(tenant.id);
      expect(row.status).toBe("healthy");
      expect(row.health?.lossObservedAt).toBeNull();
    });

    it("does not read an agent restart (counters back to zero) as loss, nor forget a recent one", async () => {
      const tenant = await createTestTenant();
      await createTestAgent(tenant.id, "agent-l3");
      await beat("agent-l3", { beacon: at(0) });
      await beat("agent-l3", { beacon: at(30, { spool_dropped: 4096 }) });
      const stamped = (await getFleet(tenant.id))[0].health?.lossObservedAt;

      await beat("agent-l3", { beacon: at(60, { spool_dropped: 0 }) }); // restart: counters reset

      const [row] = await getFleet(tenant.id);
      expect(row.health?.lossObservedAt).toBe(stamped);
      expect(row.status).toBe("degraded"); // the loss is still recent
    });

    it("is healthy again once the loss is older than the window", async () => {
      const tenant = await createTestTenant();
      const agent = await createTestAgent(tenant.id, "agent-l4");
      await beat("agent-l4", { beacon: at(0) });
      await beat("agent-l4", { beacon: at(30, { spool_dropped: 1 }) });
      expect((await getFleet(tenant.id))[0].status).toBe("degraded");

      await db
        .update(agentHealth)
        .set({ lossObservedAt: new Date(Date.now() - 11 * 60_000) })
        .where(eq(agentHealth.agentId, agent.id));

      expect((await getFleet(tenant.id))[0].status).toBe("healthy");
    });

    it("never degrades a host for the rarity evidence counters, which are not lost telemetry", async () => {
      const tenant = await createTestTenant();
      await createTestAgent(tenant.id, "agent-l5");
      await beat("agent-l5", { beacon: at(0) });
      await beat("agent-l5", { beacon: at(30, { rarity_applied: 9, rarity_withheld: 90, rarity_unapplied: 3 }) });
      expect((await getFleet(tenant.id))[0].status).toBe("healthy");
    });

    it("does not degrade a host for the watchdog, tamper or eviction counters: they are shown, not loss (#863)", async () => {
      const tenant = await createTestTenant();
      await createTestAgent(tenant.id, "agent-l7");
      await beat("agent-l7", { beacon: at(0) });
      await beat("agent-l7", {
        beacon: at(30, {
          watchdog_restarts: 4,
          tamper_events: 9,
          parent_image_evicted_live: 500,
          parent_image_evicted_dead: 90000,
        }),
      });
      const [row] = await getFleet(tenant.id);
      expect(row.status).toBe("healthy");
      expect(row.health?.lossObservedAt).toBeNull();
    });

    it("ignores a beacon older than the stored one instead of storing its lower counters", async () => {
      const tenant = await createTestTenant();
      const agent = await createTestAgent(tenant.id, "agent-l6");
      await beat("agent-l6", { beacon: at(60, { spool_dropped: 50 }) });
      await beat("agent-l6", { beacon: at(0, { spool_dropped: 5 }) }); // delivered late

      const [row] = await db.select().from(agentHealth).where(eq(agentHealth.agentId, agent.id));
      expect(row).toBeDefined();
      expect(Number(row.spoolDropped)).toBe(50);
      await beat("agent-l6", { beacon: at(90, { spool_dropped: 50 }) });
      expect((await getFleet(tenant.id))[0].status).toBe("healthy"); // no false loss from the late one
    });
  });

  it("stores the rarity evidence counters and shows them in the fleet view (#76)", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "agent-h5");
    await beat("agent-h5", {
      beacon: beacon({ rarity_applied: 7, rarity_withheld: 11, rarity_unapplied: 2 }),
    });

    const [row] = await getFleet(tenant.id);
    expect(row.health).toMatchObject({ rarityApplied: 7, rarityWithheld: 11, rarityUnapplied: 2 });
  });

  it("stores the beacon of an agent that predates the rarity counters, with zeros", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "agent-h6");
    await beat("agent-h6", { beacon: beacon() });

    const [row] = await getFleet(tenant.id);
    expect(row.health).toMatchObject({ rarityApplied: 0, rarityWithheld: 0, rarityUnapplied: 0 });
  });

  it("stores the watchdog, tamper and eviction counters and shows them in the fleet view (#863)", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "agent-h7");
    await beat("agent-h7", {
      beacon: beacon({
        watchdog_restarts: 3,
        tamper_events: 5,
        parent_image_evicted_live: 13,
        parent_image_evicted_dead: 209000,
      }),
    });

    const [row] = await getFleet(tenant.id);
    expect(row.health).toMatchObject({
      watchdogRestarts: 3,
      tamperEvents: 5,
      parentImageEvictedLive: 13,
      parentImageEvictedDead: 209000,
    });
  });

  it("stores the alerts not written and what the ETW caches shed, and shows them in the fleet view (#91)", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "agent-h9");
    await beat("agent-h9", {
      beacon: beacon({
        alerts_dropped: 8,
        etw_pid_cache_evicted: 40,
        etw_silo_evicted: 2,
        etw_marks_dropped: 1,
        etw_quarantine_unremembered: 7,
      }),
    });

    const [row] = await getFleet(tenant.id);
    expect(row.health).toMatchObject({
      alertsDropped: 8,
      etwShedding: { pidCacheEvicted: 40, siloEvicted: 2, marksDropped: 1, quarantineUnremembered: 7 },
    });
  });

  it("stores what the eBPF rings lost and shows it in the fleet view (#95)", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "agent-h10");
    await beat("agent-h10", { beacon: beacon({ ring_dropped: 1000, exec_ring_dropped: 3 }) });

    const [row] = await getFleet(tenant.id);
    expect(row.health).toMatchObject({ ringLoss: { dropped: 1000, execDropped: 3 } });
  });

  it("stores what the reordering stage could not order and shows it in the fleet view", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "agent-h11");
    await beat("agent-h11", { beacon: beacon({ reorder_late: 31, reorder_forced: 32 }) });

    const [row] = await getFleet(tenant.id);
    expect(row.health).toMatchObject({ misordering: { late: 31, forced: 32 } });
  });

  it("stores what became of the command lines the ETW sensor could not read and shows it in the fleet view", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "agent-h12");
    await beat("agent-h12", {
      beacon: beacon({ etw_cmdlines_from_creation: 28, etw_cmdlines_lost: 29, etw_creation_cmdlines_shed: 30 }),
    });

    const [row] = await getFleet(tenant.id);
    expect(row.health).toMatchObject({
      etwShedding: { cmdlinesFromCreation: 28, cmdlinesLost: 29, creationCmdlinesShed: 30 },
    });
  });

  it("stores what the correlator shed and shows it in the fleet view (agent#354)", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "agent-h13");
    await beat("agent-h13", {
      beacon: beacon({
        web_shell_pending_overflow: 41,
        web_shell_requests_evicted: 42,
        web_shell_late_window_expired: 43,
        udp_send_repeats_suppressed: 44,
        udp_send_flows_evicted: 45,
      }),
    });

    const [row] = await getFleet(tenant.id);
    expect(row.health).toMatchObject({
      correlatorShedding: {
        webShellPendingOverflow: 41,
        webShellRequestsEvicted: 42,
        webShellLateWindowExpired: 43,
        udpSendRepeatsSuppressed: 44,
        udpSendFlowsEvicted: 45,
      },
    });
    expect(row.status).not.toBe("degraded");
  });

  it("stores the beacon of an agent that predates those counters, with zeros", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "agent-h8");
    await beat("agent-h8", { beacon: beacon() });

    const [row] = await getFleet(tenant.id);
    expect(row.health).toMatchObject({
      watchdogRestarts: 0,
      tamperEvents: 0,
      parentImageEvictedLive: 0,
      parentImageEvictedDead: 0,
      alertsDropped: 0,
      etwShedding: {
        pidCacheEvicted: 0,
        siloEvicted: 0,
        marksDropped: 0,
        quarantineUnremembered: 0,
        cmdlinesFromCreation: 0,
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
    });
  });

  it("shows an agent whose sensor went silent as degraded", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "agent-h2");
    await beat("agent-h2", {
      beacon: beacon({ sensors: [{ name: "linux-ebpf", pulse_count: 4, silent: true }] }),
    });
    expect((await getFleet(tenant.id))[0].status).toBe("degraded");
  });

  it("still counts a heartbeat with no or a malformed beacon as liveness", async () => {
    const tenant = await createTestTenant();
    const old = new Date(Date.now() - 3_600_000);
    const agent = await createTestAgent(tenant.id, "agent-h3", { lastSeen: old });
    expect((await beat("agent-h3")).status).toBe(200);
    expect((await beat("agent-h3", { beacon: { timestamp_ns: "soon" } })).status).toBe(200);

    const [after] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(after).toBeDefined();
    expect(after.lastSeen!.getTime()).toBeGreaterThan(old.getTime());
    expect(await db.$count(agentHealth)).toBe(0);
    expect((await getFleet(tenant.id))[0].status).toBe("no_beacon");
  });

  it("lists silent agents first and never another tenant's agents", async () => {
    const mine = await createTestTenant();
    const other = await createTestTenant();
    const silent = await createTestAgent(mine.id, "agent-h4", { lastSeen: new Date(Date.now() - 3_600_000) });
    await createTestAgent(mine.id, "agent-h5");
    await createTestAgent(other.id, "agent-h6");

    const fleetRows = await getFleet(mine.id);
    expect(fleetRows).toHaveLength(2);
    expect(fleetRows[0].id).toBe(silent.id);
    expect(fleetRows[0].status).toBe("silent");
  });

  it("removes an agent's health with the agent", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id, "agent-h7");
    await beat("agent-h7", { beacon: beacon() });
    await db.delete(agents).where(eq(agents.id, agent.id));
    expect(await db.$count(agentHealth)).toBe(0);
  });
});
