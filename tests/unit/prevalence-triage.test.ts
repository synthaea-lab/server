import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/** Prevalence and cases run on Drizzle: the routes are tested against what they call there, the queries in tests/integration/prevalence-triage.test.ts. */
const drizzle = vi.hoisted(() => ({
  query: { cases: { findFirst: vi.fn() }, caseNarratives: { findFirst: vi.fn() } },
}));
vi.mock("@/lib/db", () => ({ db: drizzle }));
const store = vi.hoisted(() => ({ getPrevalenceBatch: vi.fn(), prunePrevalence: vi.fn() }));
vi.mock("@/lib/prevalence/prevalence", async (actual) => ({
  ...(await actual<typeof import("@/lib/prevalence/prevalence")>()),
  getPrevalenceBatch: store.getPrevalenceBatch,
  prunePrevalence: store.prunePrevalence,
}));
const ingestStats = vi.hoisted(() => ({ pruneIngestStats: vi.fn() }));
vi.mock("@/lib/ingest/stats", async (actual) => ({
  ...(await actual<typeof import("@/lib/ingest/stats")>()),
  pruneIngestStats: ingestStats.pruneIngestStats,
}));

import {
  MAX_LOOKUPS,
  describePrevalence,
  extractObservations,
  lookedUpKeys,
  observationsOfDetections,
  type PrevalenceKind,
  prevalenceKey,
  triageLines,
  type Prevalence,
} from "@/lib/prevalence/prevalence";
import { GET as getCase } from "@/app/api/cases/[id]/route";
import { GET as prune } from "@/app/api/cron/prune-prevalence/route";

const SHA = "e".repeat(64);
const exec = (over: Record<string, unknown> = {}) => ({
  type: "exec",
  image_path: "/usr/bin/curl",
  parent_comm: "bash",
  sha256: SHA,
  ...over,
});
const day = (d: number) => new Date(Date.UTC(2026, 8, d));
const prev = (hostCount: number, firstDay = 1): Prevalence => ({
  hostCount,
  eventCount: hostCount * 3,
  firstSeen: day(firstDay),
  lastSeen: day(29),
});

describe("describePrevalence", () => {
  it("says a never-seen key is new to the fleet instead of leaving it blank", () => {
    expect(describePrevalence(null)).toBe("never seen on this fleet before");
  });

  it("gives the host count and first-seen date, singular for one host", () => {
    expect(describePrevalence(prev(1, 5))).toBe("seen on 1 host, first 2026-09-05");
    expect(describePrevalence(prev(12, 2))).toBe("seen on 12 hosts, first 2026-09-02");
  });
});

describe("observationsOfDetections", () => {
  it("is the distinct observations across the detections, skipping unusable events", () => {
    const obs = observationsOfDetections([
      { event: exec() },
      { event: exec() }, // the same binary again
      { event: exec({ image_path: "/bin/ls", sha256: undefined, parent_comm: undefined }) },
      { event: { test: "data" } },
      { event: null },
    ]);
    const keys = obs.map((o) => `${o.kind}:${o.key}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain(`sha256:${SHA}`);
    expect(keys).toContain("image_path:/bin/ls");
    expect(keys).toContain("image_path:/usr/bin/curl");
  });
});

const allKeys = (obs: { kind: PrevalenceKind; key: string }[]) =>
  new Set(obs.map((o) => prevalenceKey(o.kind, o.key)));

describe("triageLines", () => {
  it("puts the rarest first, with never-seen ahead of everything", () => {
    const obs = [
      { kind: "domain" as const, key: "common.example" },
      { kind: "sha256" as const, key: SHA },
      { kind: "image_path" as const, key: "/opt/one-host" },
    ];
    const found = new Map([
      [prevalenceKey("domain", "common.example"), prev(40)],
      [prevalenceKey("image_path", "/opt/one-host"), prev(1)],
    ]);
    const { lines } = triageLines(obs, found, allKeys(obs));
    expect(lines.map((l) => l.text)).toEqual([
      "never seen on this fleet before",
      "seen on 1 host, first 2026-09-01",
      "seen on 40 hosts, first 2026-09-01",
    ]);
    expect(lines[0].label).toBe(`hash ${SHA.slice(0, 12)}…`);
  });

  it("does not call a key 'never seen' when it was never looked up", () => {
    const obs = Array.from({ length: MAX_LOOKUPS + 5 }, (_, i) => ({
      kind: "domain" as const,
      key: `d${i}.example`,
    }));
    const { lines, omitted } = triageLines(obs, new Map(), allKeys(lookedUpKeys(obs)));
    expect(lines).toHaveLength(MAX_LOOKUPS);
    expect(omitted).toBe(5);
  });

  it("counts a later detection's keys as omitted when the case-wide cap never looked them up", () => {
    const domains = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({ kind: "domain" as const, key: `d${from + i}.example` }));
    const first = domains(0, MAX_LOOKUPS);
    const second = domains(MAX_LOOKUPS, 3); // each detection is under the cap on its own
    const lookedUp = allKeys(lookedUpKeys([...first, ...second]));

    const { lines, omitted } = triageLines(second, new Map(), lookedUp);
    expect(lines).toEqual([]);
    expect(omitted).toBe(3);
  });

  it("shortens a long path for display but keeps the full key", () => {
    const long = "/" + "a".repeat(200);
    const { lines } = triageLines([{ kind: "image_path", key: long }], new Map(), allKeys([{ kind: "image_path", key: long }]));
    expect(lines[0].label.length).toBeLessThan(100);
    expect(lines[0].key).toBe(long);
  });
});

describe("GET /api/cases/[id] prevalence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    drizzle.query.caseNarratives.findFirst.mockResolvedValue(undefined);
    store.getPrevalenceBatch.mockResolvedValue(new Map());
  });

  const call = (tenant = "t1") =>
    getCase(
      new NextRequest("http://localhost/api/cases/c1", { headers: { "x-tenant-id": tenant, "x-user-id": "u1" } }),
      { params: { id: "c1" } }
    );

  it("adds each detection's triage lines, looked up within the caller's tenant", async () => {
    drizzle.query.cases.findFirst.mockResolvedValue({
      id: "c1",
      detections: [{ id: "d1", event: exec(), updatedAt: new Date(0) }],
    });
    const body = await (await call("tenant-b")).json();
    expect(body.prevalence.d1.lines.map((l: { kind: string }) => l.kind)).toEqual(
      expect.arrayContaining(["sha256", "image_path", "transition"])
    );
    expect(body.prevalence.d1.lines[0].text).toBe("never seen on this fleet before");
    expect(store.getPrevalenceBatch).toHaveBeenCalledWith(drizzle, "tenant-b", extractObservations(exec()));
  });

  it("gives a detection with no usable event an empty list", async () => {
    drizzle.query.cases.findFirst.mockResolvedValue({
      id: "c1",
      detections: [{ id: "d1", event: { test: "data" }, updatedAt: new Date(0) }],
    });
    expect((await (await call()).json()).prevalence.d1).toEqual({ lines: [], omitted: 0 });
  });
});

describe("GET /api/cron/prune-prevalence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = "cron-secret";
    delete process.env.PREVALENCE_RETENTION_DAYS;
    delete process.env.PREVALENCE_MAX_ROWS_PER_TENANT;
    store.prunePrevalence.mockResolvedValue({ expired: 0, overCap: 0 });
    ingestStats.pruneIngestStats.mockResolvedValue(0);
  });

  const call = (auth: string | null = "Bearer cron-secret") =>
    prune(
      new NextRequest("http://localhost/api/cron/prune-prevalence", {
        headers: auth ? { Authorization: auth } : {},
      })
    );

  it("refuses a call without the cron secret and deletes nothing", async () => {
    expect((await call(null)).status).toBe(401);
    expect((await call("Bearer nope")).status).toBe(401);
    expect(store.prunePrevalence).not.toHaveBeenCalled();
  });

  it("fails closed when no cron secret is configured", async () => {
    delete process.env.CRON_SECRET;
    expect((await call("Bearer undefined")).status).toBe(500);
    expect(store.prunePrevalence).not.toHaveBeenCalled();
  });

  it("uses the documented defaults and reports what it applied", async () => {
    const body = await (await call()).json();
    expect(body).toMatchObject({ retentionDays: 180, maxRowsPerTenant: 5_000_000, expired: 0, overCap: 0 });
    expect(store.prunePrevalence).toHaveBeenCalledWith(drizzle, { olderThan: new Date(body.olderThan), maxRowsPerTenant: 5_000_000 });
  });

  it("honours the environment, and refuses a value that is set but wrong", async () => {
    process.env.PREVALENCE_RETENTION_DAYS = "30";
    expect((await (await call()).json()).retentionDays).toBe(30);
    for (const bad of ["abc", "0", "-5", "1.5"]) {
      process.env.PREVALENCE_RETENTION_DAYS = bad;
      store.prunePrevalence.mockClear();
      expect((await call()).status, bad).toBe(500);
      expect(store.prunePrevalence).not.toHaveBeenCalled();
    }
  });
});
