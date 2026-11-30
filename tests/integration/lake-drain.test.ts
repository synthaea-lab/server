import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parquetReadObjects } from "hyparquet";
import type { Prisma } from "@prisma/client";
import { cleanDatabase, createTestTenant, prisma } from "../helpers/db";
import { db } from "@/lib/db";
import type { LakeStore } from "@/lib/lake/store";
import { drainLakeQueue, enqueueLakeBatch } from "@/lib/lake/writer";

/**
 * The drain's decisions against the real queue: what it writes, drops and keeps queued, and the
 * archive stamp a retried flush carries (#1093). The ingest-to-file path and concurrent drains are
 * in lake-writer.test.ts.
 */

const SHA = "a".repeat(64);
const RECEIVED = new Date(Date.UTC(2026, 9, 29, 10, 0, 0));
const NS = (d: Date) => d.getTime() * 1_000_000;

const exec = (over: Record<string, unknown> = {}) => ({
  type: "exec",
  meta: { pid: 10, comm: "bash", timestamp_ns: NS(RECEIVED) },
  image_path: "/usr/bin/curl",
  sha256: SHA,
  ...over,
});

/** Reads a Parquet file the writer produced, the way a lake consumer would. */
async function readParquet(bytes: Uint8Array): Promise<Record<string, unknown>[]> {
  const file = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return (await parquetReadObjects({ file })) as Record<string, unknown>[];
}

class MemoryStore implements Pick<LakeStore, "put" | "list"> {
  files = new Map<string, Uint8Array>();
  async put(key: string, body: Uint8Array) {
    this.files.set(key, body);
  }
  async list(prefix: string) {
    return Array.from(this.files.entries())
      .filter(([k]) => k.startsWith(prefix))
      .map(([key, body]) => ({ key, size: body.byteLength }));
  }
}

async function tenantKeeping(lakeRetentionDays: number): Promise<string> {
  const tenant = await createTestTenant();
  await prisma.tenant.update({ where: { id: tenant.id }, data: { lakeRetentionDays } });
  return tenant.id;
}

type QueuedBatch = { agentId?: string; receivedAt?: Date; flushId?: string; archivedAt?: Date };

/** Queues a batch as a row, so a test can give it the flush and stamp an earlier drain left. */
async function queue(tenantId: string, events: unknown[], batch: QueuedBatch = {}): Promise<void> {
  await prisma.lakeBatch.create({
    data: {
      tenantId,
      agentId: batch.agentId ?? "a1",
      receivedAt: batch.receivedAt ?? RECEIVED,
      events: events as Prisma.InputJsonValue,
      eventCount: events.length,
      flushId: batch.flushId ?? null,
      archivedAt: batch.archivedAt ?? null,
    },
  });
}

const queued = () => prisma.lakeBatch.findMany({ orderBy: [{ receivedAt: "asc" }, { id: "asc" }] });

beforeEach(cleanDatabase);
afterAll(async () => {
  await cleanDatabase();
  await prisma.$disconnect();
});

describe("enqueueLakeBatch", () => {
  it("stores the batch with its size, and nothing for an empty one", async () => {
    const tenantId = await tenantKeeping(90);
    await enqueueLakeBatch(db, { tenantId, agentId: "a", events: [exec(), exec()], receivedAt: RECEIVED });
    await enqueueLakeBatch(db, { tenantId, agentId: "a", events: [], receivedAt: RECEIVED });
    const rows = await queued();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tenantId, agentId: "a", receivedAt: RECEIVED, events: [exec(), exec()], eventCount: 2, flushId: null, archivedAt: null });
  });

  it("lets an insert failure reach the caller, so ingest answers 5xx", async () => {
    await expect(enqueueLakeBatch(db, { tenantId: "no-such-tenant", agentId: "a", events: [exec()], receivedAt: RECEIVED })).rejects.toThrow();
  });
});

describe("drainLakeQueue against Postgres", () => {
  it("drops, and counts, an event dated past its tenant's retention, and keeps the rest of the batch", async () => {
    const tenantId = await tenantKeeping(90);
    const old = new Date(RECEIVED.getTime() - 91 * 86_400_000);
    await queue(tenantId, [exec(), exec({ meta: { comm: "old", timestamp_ns: NS(old) } })]);
    const store = new MemoryStore();
    expect(await drainLakeQueue(db, store, { now: RECEIVED })).toMatchObject({ events: 1, files: 1, droppedPastRetention: 1, remaining: 0 });
    expect(Array.from(store.files.keys())).toEqual([expect.stringContaining("/date=2026-10-29/")]);
    expect(await queued()).toHaveLength(0);
  });

  it("applies each tenant's own retention", async () => {
    const short = await tenantKeeping(7);
    const long = await tenantKeeping(90);
    const event = exec({ meta: { comm: "x", timestamp_ns: NS(new Date(RECEIVED.getTime() - 10 * 86_400_000)) } });
    await queue(short, [event]);
    await queue(long, [event]);
    const store = new MemoryStore();
    expect(await drainLakeQueue(db, store, { now: RECEIVED })).toMatchObject({ events: 1, droppedPastRetention: 1 });
    expect(Array.from(store.files.keys()).every((k) => k.startsWith(`tenant=${long}/`))).toBe(true);
  });

  it("does nothing on an empty queue", async () => {
    const store = new MemoryStore();
    expect(await drainLakeQueue(db, store, { now: RECEIVED })).toEqual({ batches: 0, events: 0, files: 0, droppedNoRetention: 0, droppedPastRetention: 0, skippedMalformed: 0, remaining: 0 });
    expect(store.files.size).toBe(0);
  });

  it("writes one file per tenant, day and type, and empties the queue", async () => {
    const [t1, t2] = [await tenantKeeping(90), await tenantKeeping(90)];
    const nextDay = new Date(RECEIVED.getTime() + 86_400_000);
    await queue(t1, [exec(), { type: "dns_query", query: "x.test", meta: { timestamp_ns: NS(RECEIVED) } }]);
    await queue(t1, [exec({ meta: { comm: "sh", timestamp_ns: NS(nextDay) } })], { agentId: "a2", receivedAt: nextDay });
    await queue(t2, [exec()], { agentId: "a3" });
    const store = new MemoryStore();
    const result = await drainLakeQueue(db, store, { now: RECEIVED });
    expect(result).toEqual({ batches: 3, events: 4, files: 4, droppedNoRetention: 0, droppedPastRetention: 0, skippedMalformed: 0, remaining: 0 });
    expect(await queued()).toHaveLength(0);
    const keys = Array.from(store.files.keys()).map((k) => k.replace(/\/[0-9a-f]{32}\.parquet$/, ""));
    expect(keys.sort()).toEqual(
      [
        `tenant=${t1}/date=2026-10-29/type=dns_query`,
        `tenant=${t1}/date=2026-10-29/type=exec`,
        `tenant=${t1}/date=2026-10-30/type=exec`,
        `tenant=${t2}/date=2026-10-29/type=exec`,
      ].sort()
    );
  });

  it("routes an event type that is not a safe path segment to 'other' and keeps the real type in the event", async () => {
    const tenantId = await tenantKeeping(90);
    await queue(tenantId, [{ type: "../../etc/passwd", meta: { timestamp_ns: NS(RECEIVED) } }]);
    const store = new MemoryStore();
    await drainLakeQueue(db, store, { now: RECEIVED });
    const [[key, bytes]] = Array.from(store.files);
    expect(key).toMatch(new RegExp(`^tenant=${tenantId}/date=2026-10-29/type=other/[0-9a-f]{32}\\.parquet$`));
    expect(JSON.parse((await readParquet(bytes))[0].event as string).type).toBe("../../etc/passwd");
  });

  it("drops what a tenant with no retention would keep, and says how many", async () => {
    const none = await tenantKeeping(0);
    const keeping = await tenantKeeping(90);
    await queue(none, [exec(), exec()]);
    await queue(keeping, [exec()], { agentId: "a2" });
    const store = new MemoryStore();
    expect(await drainLakeQueue(db, store, { now: RECEIVED })).toMatchObject({ events: 1, files: 1, droppedNoRetention: 2, remaining: 0 });
    expect(Array.from(store.files.keys()).every((k) => k.startsWith(`tenant=${keeping}/`))).toBe(true);
    expect(await queued()).toHaveLength(0);
  });

  it("writes a queued event's source text into the file, so a timestamp above 2^53 is not rounded", async () => {
    const tenantId = await tenantKeeping(90);
    const text = `{"type":"exec","meta":{"comm":"bash","timestamp_ns":${NS(RECEIVED)}852}}`;
    await queue(tenantId, [text]);
    const store = new MemoryStore();
    expect(await drainLakeQueue(db, store, { now: RECEIVED })).toMatchObject({ events: 1, skippedMalformed: 0 });
    const rows = await readParquet(Array.from(store.files.values())[0]);
    expect(rows[0].event).toBe(text);
    expect(rows[0]).toMatchObject({ comm: "bash" });
    expect(new Date(rows[0].ts as Date)).toEqual(RECEIVED);
  });

  it("still reads a row queued as parsed objects, and skips a source text that is not JSON", async () => {
    const tenantId = await tenantKeeping(90);
    await queue(tenantId, [exec(), "{not json", '"just a string"']);
    expect(await drainLakeQueue(db, new MemoryStore(), { now: RECEIVED })).toMatchObject({ events: 1, skippedMalformed: 2 });
  });

  it("skips a malformed queued event without losing the good ones", async () => {
    const tenantId = await tenantKeeping(90);
    await queue(tenantId, [exec(), 7, null, [], { nope: true }]);
    expect(await drainLakeQueue(db, new MemoryStore(), { now: RECEIVED })).toMatchObject({ events: 1, skippedMalformed: 4 });
  });

  it("keeps a failed flush's batches and id, and the retry writes the same file under the same name (#1093)", async () => {
    const tenantId = await tenantKeeping(90);
    await queue(tenantId, [exec({ image_path: "/e/1" })]);
    await expect(drainLakeQueue(db, { put: async () => Promise.reject(new Error("disk full")) }, { now: RECEIVED })).rejects.toThrow("disk full");
    // The assignment committed before the write; the failed write left the batch queued under it.
    const [left] = await queued();
    expect(left.flushId).not.toBeNull();
    const store = new MemoryStore();
    await drainLakeQueue(db, store, { now: RECEIVED });
    expect(Array.from(store.files.keys())).toEqual([expect.stringContaining(`/${String(left.flushId).replace(/-/g, "")}.parquet`)]);
    expect(await queued()).toHaveLength(0);
  });

  it("does not let a batch that arrives between a failed drain and its retry change what the failed flush holds (#1093)", async () => {
    const tenantId = await tenantKeeping(90);
    await queue(tenantId, [exec({ image_path: "/e/1" })]);
    // The first file reaches the store, then the drain dies: the file stays, the batch stays queued.
    const survivor = new MemoryStore();
    let puts = 0;
    const crashing = {
      put: async (key: string, body: Uint8Array) => {
        await survivor.put(key, body);
        if (++puts === 1) throw new Error("crash");
      },
    };
    await expect(drainLakeQueue(db, crashing, { now: RECEIVED })).rejects.toThrow("crash");
    await queue(tenantId, [exec({ image_path: "/e/2" })], { receivedAt: new Date(RECEIVED.getTime() + 1000) });
    await drainLakeQueue(db, survivor, { now: RECEIVED });

    const seen: unknown[] = [];
    for (const bytes of Array.from(survivor.files.values())) seen.push(...(await readParquet(bytes)).map((r) => r.image_path));
    expect(seen.sort()).toEqual(["/e/1", "/e/2"]);
    // The retried flush replaced its own file; the new batch got a different flush and its own file.
    expect(survivor.files.size).toBe(2);
  });

  it("assigns a new flush to batches that arrive after another flush was assigned", async () => {
    const tenantId = await tenantKeeping(90);
    const down = { put: async () => Promise.reject(new Error("down")) };
    await queue(tenantId, [exec()]);
    await expect(drainLakeQueue(db, down, { now: RECEIVED })).rejects.toThrow("down");
    await queue(tenantId, [exec()], { receivedAt: new Date(RECEIVED.getTime() + 1000) });
    await expect(drainLakeQueue(db, down, { now: RECEIVED })).rejects.toThrow("down");
    const [a, b] = await queued();
    expect(a.flushId).not.toBeNull();
    expect(b.flushId).not.toBeNull();
    expect(a.flushId).not.toBe(b.flushId);
  });

  it("skips a flush another drain holds, and writes nothing for it", async () => {
    const tenantId = await tenantKeeping(90);
    await queue(tenantId, [exec()]);
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    let holding = () => {};
    const held = new Promise<void>((resolve) => (holding = resolve));
    // The first drain holds its flush's lock while its put waits.
    const first = drainLakeQueue(db, { put: async () => { holding(); await released; } }, { now: RECEIVED });
    await held;

    const store = new MemoryStore();
    expect(await drainLakeQueue(db, store, { now: RECEIVED })).toMatchObject({ batches: 0, files: 0, remaining: 1 });
    expect(store.files.size).toBe(0);
    release();
    expect(await first).toMatchObject({ batches: 1, remaining: 0 });
  });

  describe("the stamp of a retried flush", () => {
    const T = (min: number) => new Date(RECEIVED.getTime() + min * 60_000);
    const stampsInFile = async (store: MemoryStore) => {
      const rows = await Promise.all(Array.from(store.files.values()).map(readParquet));
      return rows.flat().map((r) => (r.archived_at as Date).getTime());
    };

    it("takes a fresh stamp at the retry after an outage where put and list both fail", async () => {
      const tenantId = await tenantKeeping(90);
      await queue(tenantId, [exec()]);
      const down = { put: async () => Promise.reject(new Error("store down")), list: async () => Promise.reject(new Error("store down")) };
      await expect(drainLakeQueue(db, down, { now: T(1) })).rejects.toThrow("store down");
      expect((await queued())[0].archivedAt).toEqual(T(1)); // committed before the put
      const store = new MemoryStore();
      await drainLakeQueue(db, store, { now: T(60) });
      expect(await stampsInFile(store)).toEqual([T(60).getTime()]);
    });

    it("takes a fresh stamp at the retry when queued batches carry a stamp but no file exists (process killed after the stamp commit)", async () => {
      const tenantId = await tenantKeeping(90);
      await queue(tenantId, [exec()], { flushId: "f1", archivedAt: T(1) });
      const store = new MemoryStore();
      await drainLakeQueue(db, store, { now: T(60) });
      expect(await stampsInFile(store)).toEqual([T(60).getTime()]);
    });

    it("keeps the stamp when a file of the flush exists", async () => {
      const tenantId = await tenantKeeping(90);
      await queue(tenantId, [exec()]);
      const store = new MemoryStore();
      const writesThenFails = {
        put: async (k: string, b: Uint8Array) => {
          await store.put(k, b);
          throw new Error("lost after put");
        },
        list: (p: string) => store.list(p),
      };
      await expect(drainLakeQueue(db, writesThenFails, { now: T(1) })).rejects.toThrow("lost after put");
      expect((await queued())[0].archivedAt).toEqual(T(1));
      await drainLakeQueue(db, store, { now: T(60) });
      expect(await stampsInFile(store)).toEqual([T(1).getTime()]);
    });

    it("fails the retry and leaves the flush queued, stamp untouched, while the store cannot list", async () => {
      const tenantId = await tenantKeeping(90);
      await queue(tenantId, [exec()], { flushId: "f1", archivedAt: T(1) });
      const put = vi.fn();
      const unhealthy = { put, list: async () => Promise.reject(new Error("list down")) };
      await expect(drainLakeQueue(db, unhealthy, { now: T(60) })).rejects.toThrow("list down");
      expect(put).not.toHaveBeenCalled();
      const left = await queued();
      expect(left).toHaveLength(1);
      expect(left[0].archivedAt).toEqual(T(1));
    });
  });
});
