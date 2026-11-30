import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/** Agent authentication reads the agent through the enrollment store. */
const agentEnrollment = vi.hoisted(() => ({ findEnrolledAgent: vi.fn() }));
vi.mock("@/lib/ingest/agent-enrollment", () => agentEnrollment);

/** Prevalence runs on Drizzle: the routes are tested against what they call there, the queries in tests/integration/prevalence.test.ts. */
const drizzle = vi.hoisted(() => ({}));
vi.mock("@/lib/db", () => ({ db: drizzle }));
const store = vi.hoisted(() => ({ getPrevalence: vi.fn(), recordObservations: vi.fn() }));
vi.mock("@/lib/prevalence/prevalence", async (actual) => ({
  ...(await actual<typeof import("@/lib/prevalence/prevalence")>()),
  getPrevalence: store.getPrevalence,
  recordObservations: store.recordObservations,
}));
const ingestStore = vi.hoisted(() => ({ insertDetection: vi.fn(), markAgentSeen: vi.fn(), recordIngest: vi.fn() }));
vi.mock("@/lib/ingest/detection-rows", () => ({ insertDetection: ingestStore.insertDetection, findKeyedDetection: vi.fn() }));
vi.mock("@/lib/ingest/last-seen", () => ({ markAgentSeen: ingestStore.markAgentSeen }));
vi.mock("@/lib/ingest/stats", async (actual) => ({
  ...(await actual<typeof import("@/lib/ingest/stats")>()),
  recordIngest: ingestStore.recordIngest,
}));

import { extractObservations } from "@/lib/prevalence/prevalence";
import { GET as getPrevalenceRoute } from "@/app/api/prevalence/route";
import { POST as ingestDetection } from "@/app/api/ingest/detection/route";

const SHA = "a".repeat(64);

const exec = (overrides: Record<string, unknown> = {}) => ({
  type: "exec",
  image_path: "/usr/bin/curl",
  parent_comm: "bash",
  sha256: SHA,
  ...overrides,
});

describe("extractObservations", () => {
  it("takes the hash, image path and parent transition from an exec", () => {
    expect(extractObservations(exec())).toEqual([
      { kind: "sha256", key: SHA },
      { kind: "image_path", key: "/usr/bin/curl" },
      { kind: "transition", key: "bash -> /usr/bin/curl" },
    ]);
  });

  it("prefers the parent's full path over its comm", () => {
    const obs = extractObservations(exec({ parent_image_path: "/usr/bin/bash" }));
    expect(obs).toContainEqual({ kind: "transition", key: "/usr/bin/bash -> /usr/bin/curl" });
  });

  it("emits no transition when the parent is unknown", () => {
    const obs = extractObservations(exec({ parent_comm: undefined }));
    expect(obs.map((o) => o.kind)).toEqual(["sha256", "image_path"]);
  });

  it("treats Windows paths case-insensitively but leaves POSIX paths alone", () => {
    const win = extractObservations(exec({ image_path: "C:\\Windows\\System32\\CMD.EXE", sha256: undefined }));
    expect(win).toContainEqual({ kind: "image_path", key: "c:\\windows\\system32\\cmd.exe" });
    const posix = extractObservations(exec({ image_path: "/tmp/Payload", sha256: undefined }));
    expect(posix).toContainEqual({ kind: "image_path", key: "/tmp/Payload" });
  });

  it("drops a sha256 that is not 64 hex characters and lowercases one that is", () => {
    expect(extractObservations(exec({ sha256: "not-a-hash" })).map((o) => o.kind)).not.toContain("sha256");
    expect(extractObservations(exec({ sha256: SHA.toUpperCase() }))[0]).toEqual({ kind: "sha256", key: SHA });
  });

  it("normalizes a DNS query to one lowercase, dot-less domain", () => {
    expect(extractObservations({ type: "dns_query", query: "Example.COM." })).toEqual([
      { kind: "domain", key: "example.com" },
    ]);
  });

  it("bounds an attacker-chosen key rather than storing it", () => {
    expect(extractObservations(exec({ image_path: "/" + "a".repeat(2000), sha256: undefined, parent_comm: undefined }))).toEqual([]);
  });

  it("yields nothing for shapes it does not understand", () => {
    for (const event of [null, "exec", 3, [], {}, { type: "file_open", path: "/x" }, { type: "exec" }]) {
      expect(extractObservations(event), JSON.stringify(event)).toEqual([]);
    }
  });
});

describe("GET /api/prevalence", () => {
  beforeEach(() => vi.clearAllMocks());

  const req = (qs: string, headers: Record<string, string> = { "x-tenant-id": "t1", "x-user-id": "u1" }) =>
    new NextRequest(`http://localhost/api/prevalence${qs}`, { headers });

  it("answers seen:false, not 404, for an unknown key", async () => {
    store.getPrevalence.mockResolvedValue(null);
    const res = await getPrevalenceRoute(req("?kind=domain&key=x.example"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: "domain", key: "x.example", seen: false });
  });

  it("scopes the lookup to the caller's tenant", async () => {
    const seen = { hostCount: 2, eventCount: 2, firstSeen: new Date(0), lastSeen: new Date(0) };
    store.getPrevalence.mockResolvedValue(seen);
    const res = await getPrevalenceRoute(req("?kind=domain&key=x.example", { "x-tenant-id": "tenant-b", "x-user-id": "u1" }));
    expect(store.getPrevalence).toHaveBeenCalledWith(drizzle, "tenant-b", "domain", "x.example");
    expect(await res.json()).toEqual({ kind: "domain", key: "x.example", seen: true, ...seen, firstSeen: seen.firstSeen.toISOString(), lastSeen: seen.lastSeen.toISOString() });
  });

  it("rejects an unknown kind and a missing key", async () => {
    expect((await getPrevalenceRoute(req("?kind=bogus&key=x"))).status).toBe(400);
    expect((await getPrevalenceRoute(req("?kind=domain"))).status).toBe(400);
  });
});

describe("detection ingest feeds prevalence", () => {
  const SECRET = "test-proxy-secret";
  const ingest = () =>
    ingestDetection(
      new NextRequest("http://localhost/api/ingest/detection", {
        method: "POST",
        headers: {
          "X-Proxy-Secret": SECRET,
          "X-Client-Cert-Verified": "SUCCESS",
          "X-Client-Cert-Subject": "CN=agent-1,O=synthaea",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          timestamp_ns: 1_700_000_000_000_000_000,
          technique: "T1059",
          severity: "high",
          event: exec(),
          meta: {},
        }),
      })
    );

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NGINX_PROXY_SECRET = SECRET;
    agentEnrollment.findEnrolledAgent.mockResolvedValue({ id: "a1", tenantId: "t1", tenant: {} });
  });

  it("records the event's observations for the agent's tenant", async () => {
    expect((await ingest()).status).toBe(200);
    expect(store.recordObservations).toHaveBeenCalledTimes(1);
    expect(store.recordObservations).toHaveBeenCalledWith(drizzle, "t1", "a1", expect.any(Date), extractObservations(exec()));
  });

  // Regression guard: the detection is already stored when counters run, and a
  // 500 here would make the agent retry and duplicate it.
  it("still accepts the detection when the counter update fails", async () => {
    store.recordObservations.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await ingest();
    expect(res.status).toBe(200);
    expect(ingestStore.insertDetection).toHaveBeenCalledTimes(1);
  });
});
