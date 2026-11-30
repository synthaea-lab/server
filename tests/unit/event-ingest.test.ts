import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/** Agent authentication reads the agent through the enrollment store. */
const agentEnrollment = vi.hoisted(() => ({ findEnrolledAgent: vi.fn() }));
vi.mock("@/lib/ingest/agent-enrollment", () => agentEnrollment);

/** The ingest runs on Drizzle: the route is tested against the store functions it calls there. */
const drizzle = vi.hoisted(() => ({}));
vi.mock("@/lib/db", () => ({ db: drizzle }));
const store = vi.hoisted(() => ({
  recordSightings: vi.fn(),
  enqueueLakeBatch: vi.fn(),
  markAgentSeen: vi.fn(),
  findStoredLoss: vi.fn(),
  saveBeacon: vi.fn(),
  recordIngest: vi.fn(),
}));
vi.mock("@/lib/ingest/last-seen", () => ({ markAgentSeen: store.markAgentSeen }));
vi.mock("@/lib/ingest/beacon-store", () => ({ findStoredLoss: store.findStoredLoss, saveBeacon: store.saveBeacon }));
vi.mock("@/lib/ingest/stats", async (actual) => ({
  ...(await actual<typeof import("@/lib/ingest/stats")>()),
  recordIngest: store.recordIngest,
}));
vi.mock("@/lib/prevalence/prevalence", async (actual) => ({
  ...(await actual<typeof import("@/lib/prevalence/prevalence")>()),
  recordSightings: store.recordSightings,
}));
vi.mock("@/lib/lake/writer", async (actual) => ({
  ...(await actual<typeof import("@/lib/lake/writer")>()),
  enqueueLakeBatch: store.enqueueLakeBatch,
}));

import { POST } from "@/app/api/ingest/events/route";
import { POST as postV1Events } from "@/app/api/v1/ingest/events/route";
import { POST as postV1Heartbeat } from "@/app/api/v1/ingest/heartbeat/route";
import { POST as postHeartbeat } from "@/app/api/ingest/heartbeat/route";
import { aggregateSightings, type Sighting } from "@/lib/prevalence/prevalence";

const SECRET = "test-proxy-secret";
const SHA = "c".repeat(64);
const NOW = Date.UTC(2026, 8, 30, 12, 0, 0);

const AGENT_HEADERS = {
  "X-Proxy-Secret": SECRET,
  "X-Client-Cert-Verified": "SUCCESS",
  "X-Client-Cert-Subject": "CN=agent-1,O=synthaea",
  "Content-Type": "application/json",
};

const exec = (over: Record<string, unknown> = {}) => ({
  type: "exec",
  meta: { timestamp_ns: NOW * 1_000_000 },
  image_path: "/usr/bin/curl",
  parent_comm: "bash",
  sha256: SHA,
  ...over,
});


/** What each request added to the ingest stats (#899): the arguments of `recordIngest`. */
const stats = () =>
  store.recordIngest.mock.calls.map(([, tenantId, agentId, kind, outcome, at]) => ({ tenantId, agentId, kind, at, ...outcome }));

/** The outcome fields of each `stats()` entry: received, accepted, skipped, refused status. */
const counted = () => stats().map((v) => [v.received, v.accepted, v.skipped, v.refusedStatus]);

const post = (body: unknown, headers: Record<string, string> = AGENT_HEADERS, handler = POST) =>
  handler(
    new NextRequest("http://localhost/api/ingest/events", {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );

/** The sightings the route handed to `recordSightings`, with the tenant and agent each was written for. */
function writtenSightings(): (Sighting & { tenantId: string; agentId: string })[] {
  return store.recordSightings.mock.calls.flatMap((call) => {
    const [client, tenantId, agentId, sightings] = call as [unknown, string, string, Sighting[]];
    expect(client).toBe(drizzle);
    return sightings.map((sighting) => ({ ...sighting, tenantId, agentId }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  process.env.NGINX_PROXY_SECRET = SECRET;
  agentEnrollment.findEnrolledAgent.mockResolvedValue({ id: "a1", tenantId: "t1", ring: "prod" });
  store.markAgentSeen.mockResolvedValue({});
  store.recordIngest.mockResolvedValue(undefined);
  store.recordSightings.mockResolvedValue(undefined);
  store.enqueueLakeBatch.mockResolvedValue(undefined);
});

describe("POST /api/ingest/events authentication", () => {
  it("refuses forged mTLS headers without the proxy secret", async () => {
    const { "X-Proxy-Secret": _omit, ...forged } = AGENT_HEADERS;
    expect((await post({ events: [exec()] }, forged)).status).toBe(403);
    expect(writtenSightings()).toHaveLength(0);
  });

  it("refuses a request without a verified client certificate", async () => {
    const headers = { "X-Proxy-Secret": SECRET, "Content-Type": "application/json" };
    expect((await post({ events: [exec()] }, headers)).status).toBe(401);
  });

  it("refuses an agent that is not enrolled", async () => {
    agentEnrollment.findEnrolledAgent.mockResolvedValue(null);
    expect((await post({ events: [exec()] })).status).toBe(403);
    expect(writtenSightings()).toHaveLength(0);
  });
});

describe("POST /api/ingest/events payload", () => {
  it("answers with the shape transport::UploadResponse reads", async () => {
    const res = await post({ agent_id: null, events: [exec(), exec()] });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.accepted).toBe(2);
    expect(typeof body.batch_id).toBe("string");
  });

  it("accepts an empty batch", async () => {
    const res = await post({ agent_id: null, events: [] });
    expect((await res.json()).accepted).toBe(0);
    expect(writtenSightings()).toHaveLength(0);
  });

  it("skips malformed entries instead of rejecting the whole batch", async () => {
    const res = await post({ events: [exec(), null, "x", 3, {}, { type: 5 }, exec()] });
    expect(res.status).toBe(200);
    expect((await res.json()).accepted).toBe(2);
  });

  it("rejects a body that is not JSON, or has no events array", async () => {
    expect((await post("{not json")).status).toBe(400);
    expect((await post({ agent_id: null })).status).toBe(400);
    expect((await post({ events: "nope" })).status).toBe(400);
  });

  it("rejects an oversized batch and an oversized body", async () => {
    expect((await post({ events: Array.from({ length: 1001 }, () => exec()) })).status).toBe(413);
    const huge = { events: [exec({ cmdline: "x".repeat(5 * 1024 * 1024) })] };
    expect((await post(huge)).status).toBe(413);
    expect(writtenSightings()).toHaveLength(0);
  });

  it("ignores the agent_id in the body: identity is the certificate", async () => {
    await post({ agent_id: "someone-else", events: [exec()] });
    expect(agentEnrollment.findEnrolledAgent).toHaveBeenCalledWith(expect.anything(), "agent-1");
    expect(store.markAgentSeen.mock.calls[0][1]).toBe("a1");
  });
});

describe("POST /api/ingest/events feeds prevalence", () => {
  it("writes a batch in one call, one sighting per distinct key, with counts", async () => {
    await post({ events: [exec(), exec(), exec({ image_path: "/bin/ls", sha256: undefined })] });
    expect(store.recordSightings).toHaveBeenCalledTimes(1);
    const sightings = writtenSightings();
    const curlPath = sightings.find((s) => s.key === "/usr/bin/curl");
    expect(curlPath?.count).toBe(2); // two curl execs folded into one row
    expect(sightings.map((s) => s.kind)).toEqual(
      expect.arrayContaining(["sha256", "image_path", "transition"])
    );
  });

  it("scopes rows to the agent's tenant and agent", async () => {
    await post({ events: [exec()] });
    for (const sighting of writtenSightings()) {
      expect(sighting.tenantId).toBe("t1");
      expect(sighting.agentId).toBe("a1");
    }
  });

  it("uses the event's own time, so a flushed spool does not look new", async () => {
    const old = Date.UTC(2026, 8, 1);
    await post({ events: [exec({ meta: { timestamp_ns: old * 1_000_000 } })] });
    expect(writtenSightings()[0].firstSeen).toEqual(new Date(old));
    expect(writtenSightings()[0].lastSeen).toEqual(new Date(old));
  });

  it("replaces a far-future or unusable timestamp with now", async () => {
    const future = NOW + 30 * 24 * 60 * 60 * 1000;
    for (const meta of [{ timestamp_ns: future * 1_000_000 }, { timestamp_ns: 0 }, { timestamp_ns: "x" }, {}, undefined]) {
      store.recordSightings.mockClear();
      await post({ events: [exec({ meta })] });
      expect(writtenSightings()[0].firstSeen).toEqual(new Date(NOW));
    }
  });

  // The agent drops a spooled segment on any 2xx; a counter failure must not
  // make it retry a batch that is otherwise fine.
  it("still accepts the batch when the counter update fails", async () => {
    store.recordSightings.mockRejectedValue(new Error("db down"));
    const res = await post({ events: [exec()] });
    expect(res.status).toBe(200);
    expect(store.markAgentSeen).toHaveBeenCalled();
  });

  it("marks the agent alive, like a heartbeat", async () => {
    await post({ events: [exec()] });
    expect(store.markAgentSeen.mock.calls[0][2]).toEqual(new Date(NOW));
  });
});

describe("POST /api/ingest/events counts ingest health (#899)", () => {
  it("counts an accepted batch with its skipped entries and its worst lag", async () => {
    const late = NOW - 90_000;
    await post({ events: [exec(), null, exec({ meta: { timestamp_ns: late * 1_000_000 } }), "x"] });
    expect(stats()).toEqual([
      {
        tenantId: "t1", agentId: "a1", kind: "events", at: new Date(NOW),
        received: 4, accepted: 2, skipped: 2, refusedStatus: null, lag: { sumMs: 90_000, count: 2, maxMs: 90_000 },
      },
    ]);
  });

  it("counts a refused batch by status class, for the agent that sent it", async () => {
    await post("{not json");
    await post({ events: Array.from({ length: 1001 }, () => exec()) });
    expect(stats().map((v) => [v.received, v.accepted, v.skipped, v.refusedStatus, v.lag])).toEqual([
      [0, 0, 0, 400, null],
      [1001, 0, 0, 413, null],
    ]);
  });

  it("counts an internal failure as a refusal of the 5xx class", async () => {
    // The lake queue is the one write that must not be lost, so its failure is the 5xx.
    process.env.LAKE_DIR = "/nonexistent/lake";
    store.enqueueLakeBatch.mockRejectedValue(new Error("db down"));
    try {
      expect((await post({ events: [exec()] })).status).toBe(500);
    } finally {
      delete process.env.LAKE_DIR;
    }
    expect(stats().map((v) => v.refusedStatus)).toEqual([500]);
  });

  it("does not fail an ingest, and so does not make the agent resend, when the lastSeen update fails", async () => {
    store.markAgentSeen.mockRejectedValue(new Error("db down"));
    expect((await post({ events: [exec()] })).status).toBe(200);
    // Counted as accepted, not as a refusal.
    expect(counted()).toEqual([[1, 1, 0, null]]);
  });

  it("counts nothing before the agent is identified", async () => {
    const { "X-Proxy-Secret": _omit, ...forged } = AGENT_HEADERS;
    await post({ events: [exec()] }, forged);
    agentEnrollment.findEnrolledAgent.mockResolvedValue(null);
    await post({ events: [exec()] });
    expect(stats()).toHaveLength(0);
  });

  it("does not fail an ingest when the stats write fails", async () => {
    // The real `recordIngest`, on a client that fails every query.
    const actual = await vi.importActual<typeof import("@/lib/ingest/stats")>("@/lib/ingest/stats");
    store.recordIngest.mockImplementation(actual.recordIngest);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await post({ events: [exec()] })).status).toBe(200);
    expect(logged).toHaveBeenCalledWith("Ingest stats update failed:", expect.any(Error));
    logged.mockRestore();
  });

  it("counts a heartbeat's beacon only when it was stored", async () => {
    store.findStoredLoss.mockResolvedValue(null);
    store.saveBeacon.mockResolvedValue(undefined);
    store.markAgentSeen.mockResolvedValue({ id: "a1", tenantId: "t1", ring: "prod", lastSeen: new Date(NOW) });
    const beat = (body: unknown) =>
      postHeartbeat(
        new NextRequest("http://localhost/api/ingest/heartbeat", {
          method: "POST",
          headers: AGENT_HEADERS,
          body: JSON.stringify(body),
        })
      );
    await beat({});
    await beat({ beacon: { not: "a beacon" } });
    expect(stats()).toHaveLength(0);
    await beat({
      beacon: { timestamp_ns: NOW * 1_000_000, agent_version: "1.0.0", sensors: [], spool_bytes: 0, spool_dropped: 0, enrich_dropped: 0 },
    });
    expect(store.saveBeacon).toHaveBeenCalledTimes(1);
    expect(stats().map((v) => [v.kind, v.received, v.accepted])).toEqual([["beacon", 1, 1]]);
  });
});

describe("aggregateSightings", () => {
  it("keeps the earliest and latest time and counts events per key", () => {
    const k = { kind: "domain" as const, key: "x.example" };
    const rows = aggregateSightings([
      { at: new Date(20), observations: [k] },
      { at: new Date(5), observations: [k] },
      { at: new Date(10), observations: [k, { kind: "domain", key: "y.example" }] },
    ]);
    const x = rows.find((r) => r.key === "x.example")!;
    expect(x).toMatchObject({ count: 3, firstSeen: new Date(5), lastSeen: new Date(20) });
    expect(rows).toHaveLength(2);
  });
});

describe("versioned paths the agent actually uses", () => {
  it("serve the same handlers as the unversioned ones", () => {
    expect(postV1Events).toBe(POST);
    expect(postV1Heartbeat).toBe(postHeartbeat);
  });
});
