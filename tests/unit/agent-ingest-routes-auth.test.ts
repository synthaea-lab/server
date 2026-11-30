import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * The agent authentication answers of the ingest routes, pinned per route: they must stay the
 * same whichever code produces them (the routes share `authenticateAgent`).
 */
/** Agent authentication reads the agent through the enrollment store. */
const agentEnrollment = vi.hoisted(() => ({ findEnrolledAgent: vi.fn() }));
vi.mock("@/lib/ingest/agent-enrollment", () => agentEnrollment);

/** The routes run on Drizzle: they are tested against the store functions they call there. */
vi.mock("@/lib/db", () => ({ db: {} }));
const store = vi.hoisted(() => ({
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

import { POST as detection } from "@/app/api/ingest/detection/route";
import { POST as heartbeat } from "@/app/api/ingest/heartbeat/route";
import { POST as decoy } from "@/app/api/ingest/decoy/route";

const SECRET = "test-proxy-secret";
const valid = {
  "X-Proxy-Secret": SECRET,
  "X-Client-Cert-Verified": "SUCCESS",
  "X-Client-Cert-Subject": "CN=agent-1,O=synthaea",
  "Content-Type": "application/json",
};

const routes = [
  ["detection", detection],
  ["heartbeat", heartbeat],
  ["decoy", decoy],
] as const;

const call = (
  route: (req: NextRequest) => Promise<Response>,
  headers: Record<string, string>,
  body: unknown = {}
) => route(new NextRequest("http://localhost/api/ingest/x", { method: "POST", headers, body: JSON.stringify(body) }));

const answer = async (res: Response) => ({ status: res.status, body: await res.json() });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  process.env.NGINX_PROXY_SECRET = SECRET;
  agentEnrollment.findEnrolledAgent.mockResolvedValue({ id: "agent-db", tenantId: "tenant-db", ring: "canary" });
  store.markAgentSeen.mockResolvedValue({
    id: "agent-db",
    tenantId: "tenant-db",
    ring: "canary",
    lastSeen: new Date("2026-01-01T00:00:00Z"),
  });
  store.recordIngest.mockResolvedValue(undefined);
});

describe.each(routes)("POST /api/ingest/%s agent authentication", (_, route) => {
  it("refuses a request that did not come through the proxy with 403", async () => {
    expect(await answer(await call(route, { ...valid, "X-Proxy-Secret": "forged" }))).toEqual({
      status: 403,
      body: { error: "Forbidden - invalid proxy authentication" },
    });
    expect(agentEnrollment.findEnrolledAgent).not.toHaveBeenCalled();
    expect(store.markAgentSeen).not.toHaveBeenCalled();
  });

  it("refuses a request without a verified client certificate with 401", async () => {
    expect(await answer(await call(route, { ...valid, "X-Client-Cert-Verified": "NONE" }))).toEqual({
      status: 401,
      body: { error: "Unauthorized - mTLS authentication required" },
    });
  });

  it("refuses a certificate subject with no CN with 400", async () => {
    expect(await answer(await call(route, { ...valid, "X-Client-Cert-Subject": "O=synthaea" }))).toEqual({
      status: 400,
      body: { error: "Invalid certificate subject" },
    });
  });

  it("refuses a certificate naming no enrolled agent with 403", async () => {
    agentEnrollment.findEnrolledAgent.mockResolvedValue(null);

    expect(await answer(await call(route, valid))).toEqual({
      status: 403,
      body: { error: "Agent not enrolled" },
    });
  });

  it("answers 500 when the agent lookup fails", async () => {
    agentEnrollment.findEnrolledAgent.mockRejectedValue(new Error("connection lost"));

    expect(await answer(await call(route, valid))).toEqual({
      status: 500,
      body: { error: "Internal server error" },
    });
  });
});

describe("POST /api/ingest/heartbeat", () => {
  it("marks the authenticated agent seen and answers with its id, ring and last-seen time", async () => {
    expect(await answer(await call(heartbeat, valid))).toEqual({
      status: 200,
      body: { status: "ok", agentId: "agent-db", ring: "canary", lastSeen: "2026-01-01T00:00:00.000Z" },
    });
    expect(store.markAgentSeen).toHaveBeenCalledTimes(1);
    expect(store.markAgentSeen).toHaveBeenCalledWith(expect.anything(), "agent-db");
  });

  it("stores a beacon whose counter would overflow a BIGINT, with that counter saturated", async () => {
    store.findStoredLoss.mockResolvedValue(null);
    store.saveBeacon.mockResolvedValue(undefined);
    const beacon = {
      timestamp_ns: 1_790_000_000_000_000_000,
      agent_version: "0.1.0",
      sensors: [],
      spool_bytes: 0,
      spool_dropped: 2 ** 64,
      enrich_dropped: 0,
    };

    expect((await call(heartbeat, valid, { agent_id: "agent-1", beacon })).status).toBe(200);
    expect(store.saveBeacon).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "agent-db" }),
      expect.objectContaining({ spoolDropped: BigInt("9223372036854774784") })
    );
    expect(store.recordIngest).toHaveBeenCalledTimes(1);
    expect(console.error).not.toHaveBeenCalled();
  });
});
