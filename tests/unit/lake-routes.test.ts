import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const agentEnrollment = vi.hoisted(() => ({ findEnrolledAgent: vi.fn() }));
vi.mock("@/lib/ingest/agent-enrollment", () => agentEnrollment);
const seen = vi.hoisted(() => ({ markAgentSeen: vi.fn() }));
vi.mock("@/lib/ingest/last-seen", () => seen);

/** The lake's stores and prevalence run on Drizzle: the routes are tested against what they call there. */
const drizzle = vi.hoisted(() => ({}));
vi.mock("@/lib/db", () => ({ db: drizzle }));
const lake = vi.hoisted(() => ({ enqueueLakeBatch: vi.fn(), drainLakeQueue: vi.fn(), pruneLake: vi.fn() }));
vi.mock("@/lib/lake/writer", async (actual) => ({
  ...(await actual<typeof import("@/lib/lake/writer")>()),
  enqueueLakeBatch: lake.enqueueLakeBatch,
  drainLakeQueue: lake.drainLakeQueue,
}));
vi.mock("@/lib/lake/retention", () => ({ pruneLake: lake.pruneLake }));
vi.mock("@/lib/prevalence/prevalence", async (actual) => ({
  ...(await actual<typeof import("@/lib/prevalence/prevalence")>()),
  recordSightings: vi.fn(),
}));

import { POST as ingestEvents } from "@/app/api/ingest/events/route";
import { GET as writeLake } from "@/app/api/cron/write-lake/route";
import { GET as pruneLake } from "@/app/api/cron/prune-lake/route";
import { FsLakeStore, LakeNotDeletableError } from "@/lib/lake/store";
import type { DrainResult } from "@/lib/lake/writer";
import type { RetentionResult } from "@/lib/lake/retention";

const SECRET = "test-proxy-secret";
const NOW = Date.UTC(2026, 9, 29, 10, 0, 0);
const AGENT_HEADERS = {
  "X-Proxy-Secret": SECRET,
  "X-Client-Cert-Verified": "SUCCESS",
  "X-Client-Cert-Subject": "CN=agent-1,O=synthaea",
  "Content-Type": "application/json",
};
const exec = (over: Record<string, unknown> = {}) => ({
  type: "exec",
  meta: { comm: "bash", timestamp_ns: NOW * 1_000_000 },
  image_path: "/usr/bin/curl",
  ...over,
});

const postEvents = (body: unknown) =>
  ingestEvents(new NextRequest("http://localhost/api/ingest/events", { method: "POST", headers: AGENT_HEADERS, body: JSON.stringify(body) }));

let lakeDir: string;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  lakeDir = await mkdtemp(path.join(os.tmpdir(), "lake-route-"));
  process.env.NGINX_PROXY_SECRET = SECRET;
  process.env.CRON_SECRET = "cron-secret";
  delete process.env.LAKE_DIR;
  delete process.env.LAKE_WRITER_MAX_BATCHES;
  agentEnrollment.findEnrolledAgent.mockResolvedValue({ id: "a1", tenantId: "t1", ring: "prod" });
  seen.markAgentSeen.mockResolvedValue({});
  lake.enqueueLakeBatch.mockResolvedValue(undefined);
});

/** The batch the ingest route queued, as it handed it to `enqueueLakeBatch`. */
function queuedBatch(): { tenantId: string; agentId: string; events: string[]; receivedAt: Date } {
  expect(lake.enqueueLakeBatch).toHaveBeenCalledTimes(1);
  const [client, batch] = lake.enqueueLakeBatch.mock.calls[0];
  expect(client).toBe(drizzle);
  return batch;
}

afterEach(async () => {
  vi.useRealTimers();
  await rm(lakeDir, { recursive: true, force: true });
});

describe("POST /api/ingest/events and the lake queue", () => {
  it("queues nothing while the lake is off", async () => {
    expect((await postEvents({ events: [exec()] })).status).toBe(200);
    expect(lake.enqueueLakeBatch).not.toHaveBeenCalled();
  });

  it("queues the accepted events of the batch for the agent's tenant, and not the malformed ones", async () => {
    process.env.LAKE_DIR = lakeDir;
    const res = await postEvents({ events: [exec(), 7, { nope: true }, exec({ image_path: "/bin/ls" })] });
    expect(res.status).toBe(200);
    expect((await res.json()).accepted).toBe(2);
    const batch = queuedBatch();
    expect(batch).toMatchObject({ tenantId: "t1", agentId: "a1", receivedAt: new Date(NOW) });
    // The queue holds each event's text as received, not the parsed object.
    expect(batch.events.map((e: string) => JSON.parse(e))).toEqual([exec(), exec({ image_path: "/bin/ls" })]);
  });

  it("queues the text of an event as the agent sent it, integers above 2^53 included", async () => {
    process.env.LAKE_DIR = lakeDir;
    const body = '{"events": [ {"type":"exec","meta":{"timestamp_ns":1793287944852336852}} ,7,{"type":"dns_query","query":"a]b,\\"c"} ]}';
    expect((await ingestEvents(new NextRequest("http://localhost/api/ingest/events", { method: "POST", headers: AGENT_HEADERS, body }))).status).toBe(200);
    expect(queuedBatch().events).toEqual([
      '{"type":"exec","meta":{"timestamp_ns":1793287944852336852}}',
      '{"type":"dns_query","query":"a]b,\\"c"}',
    ]);
  });

  it("does not answer 500 for a lastSeen failure after the batch is queued", async () => {
    process.env.LAKE_DIR = lakeDir;
    seen.markAgentSeen.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await postEvents({ events: [exec()] })).status).toBe(200);
    queuedBatch();
  });

  it("answers 500 when the batch cannot be queued, so the agent keeps its segment", async () => {
    process.env.LAKE_DIR = lakeDir;
    lake.enqueueLakeBatch.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await postEvents({ events: [exec()] })).status).toBe(500);
    expect(seen.markAgentSeen).not.toHaveBeenCalled();
  });

  it("hands the queue no event for a batch with no accepted event", async () => {
    process.env.LAKE_DIR = lakeDir;
    expect((await postEvents({ events: [7, null] })).status).toBe(200);
    // `enqueueLakeBatch` writes no row for an empty batch (tests/integration/lake-drain.test.ts).
    expect(queuedBatch().events).toEqual([]);
  });
});

describe("GET /api/cron/write-lake", () => {
  const call = (auth: string | null = "Bearer cron-secret") =>
    writeLake(new NextRequest("http://localhost/api/cron/write-lake", { headers: auth ? { Authorization: auth } : {} }));
  const drained: DrainResult = { batches: 1, events: 1, files: 1, droppedNoRetention: 0, droppedPastRetention: 0, skippedMalformed: 0, remaining: 0 };

  it("refuses a call without the cron secret and drains nothing", async () => {
    process.env.LAKE_DIR = lakeDir;
    expect((await call(null)).status).toBe(401);
    expect((await call("Bearer nope")).status).toBe(401);
    expect(lake.drainLakeQueue).not.toHaveBeenCalled();
  });

  it("answers 503 while the lake is off", async () => {
    expect((await call()).status).toBe(503);
    expect(lake.drainLakeQueue).not.toHaveBeenCalled();
  });

  it("drains the queue into the store under LAKE_DIR, at most LAKE_WRITER_MAX_BATCHES, and reports the counts", async () => {
    process.env.LAKE_DIR = lakeDir;
    process.env.LAKE_WRITER_MAX_BATCHES = "5";
    lake.drainLakeQueue.mockResolvedValue(drained);
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...drained, maxBatches: 5 });
    expect(lake.drainLakeQueue).toHaveBeenCalledWith(drizzle, expect.any(FsLakeStore), { maxBatches: 5 });
  });

  it("refuses a LAKE_WRITER_MAX_BATCHES that is set but wrong", async () => {
    process.env.LAKE_DIR = lakeDir;
    process.env.LAKE_WRITER_MAX_BATCHES = "lots";
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await call()).status).toBe(500);
    expect(lake.drainLakeQueue).not.toHaveBeenCalled();
  });

  it("answers 500 when the drain fails", async () => {
    process.env.LAKE_DIR = lakeDir;
    lake.drainLakeQueue.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await call()).status).toBe(500);
  });
});

describe("GET /api/cron/prune-lake", () => {
  const call = (auth: string | null = "Bearer cron-secret") =>
    pruneLake(new NextRequest("http://localhost/api/cron/prune-lake", { headers: auth ? { Authorization: auth } : {} }));
  const OLD = "tenant=t1/date=2020-01-01/type=exec/f.parquet";
  const pruned = (over: Partial<RetentionResult> = {}): RetentionResult => ({
    runId: "r1",
    partitionsDeleted: 1,
    filesDeleted: 1,
    bytesDeleted: 6,
    notEmpty: 0,
    failedPartitions: 0,
    errors: [],
    orphanTenantPrefixes: 0,
    ...over,
  });

  it("refuses a call without the cron secret and deletes nothing", async () => {
    process.env.LAKE_DIR = lakeDir;
    await new FsLakeStore(lakeDir).put(OLD, new Uint8Array(1));
    expect((await call(null)).status).toBe(401);
    expect((await call("Bearer nope")).status).toBe(401);
    expect(lake.pruneLake).not.toHaveBeenCalled();
    expect(await readdir(lakeDir)).toEqual(["tenant=t1"]);
  });

  it("answers 503 while the lake is off", async () => {
    expect((await call()).status).toBe(503);
    expect(lake.pruneLake).not.toHaveBeenCalled();
  });

  it("prunes the store under LAKE_DIR and reports the counts", async () => {
    process.env.LAKE_DIR = lakeDir;
    lake.pruneLake.mockResolvedValue(pruned());
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(pruned());
    expect(lake.pruneLake).toHaveBeenCalledWith(drizzle, expect.any(FsLakeStore), new Date(NOW));
  });

  it("answers 500 with the counts and errors when a partition could not be recorded or fully deleted", async () => {
    process.env.LAKE_DIR = lakeDir;
    lake.pruneLake.mockResolvedValueOnce(pruned({ partitionsDeleted: 0, failedPartitions: 1, errors: ["db down"] }));
    lake.pruneLake.mockResolvedValueOnce(pruned({ notEmpty: 1 }));
    const unrecorded = await call();
    expect(unrecorded.status).toBe(500);
    expect(await unrecorded.json()).toMatchObject({ partitionsDeleted: 0, failedPartitions: 1 });
    expect((await call()).status).toBe(500);
  });

  it("answers 500 with the reason when the store cannot prove a deletion", async () => {
    process.env.LAKE_DIR = lakeDir;
    lake.pruneLake.mockRejectedValue(new LakeNotDeletableError("Bucket lake has versioning Enabled"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Bucket lake has versioning Enabled" });
  });

  it("answers 500 without the reason when the database fails", async () => {
    process.env.LAKE_DIR = lakeDir;
    lake.pruneLake.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Internal server error" });
  });
});
