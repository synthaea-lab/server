import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { cleanDatabase, createTestTenant } from "../helpers/db";
import { db, type Db } from "@/lib/db";
import { lakeDeletions, tenants } from "@/lib/db/schema";
import { LakeNotDeletableError, type LakeStore } from "@/lib/lake/store";
import { manifestHash, pruneLake } from "@/lib/lake/retention";

/**
 * What a retention run decides, and the `lake_deletions` rows it leaves, against Postgres and a
 * store in memory whose deletions can be made to fail. The run over files the writer wrote is in
 * lake-retention.test.ts.
 */

const NOW = new Date(Date.UTC(2026, 9, 29, 15, 30, 0));
const file = (tenant: string, date: string, type = "exec", name = "f") => `tenant=${tenant}/date=${date}/type=${type}/${name}.parquet`;

/** A store in memory. `stuck` keys cannot be removed (reported), `throwAfter` makes `delete` throw once that many keys have gone. */
class MemoryStore implements LakeStore {
  files = new Map<string, number>();
  stuck = new Set<string>();
  throwAfter: number | null = null;
  listThrowsAfterDelete = false;
  assertDeletable?: () => Promise<void>;
  deleted = false;
  async put(key: string, body: Uint8Array) { this.files.set(key, body.length); }
  async list(prefix: string) {
    if (this.deleted && this.listThrowsAfterDelete && prefix !== "") throw new Error("list failed");
    return Array.from(this.files).filter(([k]) => k.startsWith(prefix)).map(([key, size]) => ({ key, size })).sort((a, b) => (a.key < b.key ? -1 : 1));
  }
  async delete(keys: string[]) {
    this.deleted = true;
    const result = { deleted: [] as string[], failed: [] as { key: string; error: string }[] };
    for (const k of keys) {
      if (this.throwAfter !== null && result.deleted.length >= this.throwAfter) throw new Error("connection reset");
      if (this.stuck.has(k)) { result.failed.push({ key: k, error: "AccessDenied" }); continue; }
      this.files.delete(k);
      result.deleted.push(k);
    }
    return result;
  }
}

async function tenantKeeping(lakeRetentionDays: number): Promise<string> {
  const tenant = await createTestTenant();
  await db.update(tenants).set({ lakeRetentionDays }).where(eq(tenants.id, tenant.id));
  return tenant.id;
}

const deletions = () => db.select().from(lakeDeletions);

type DatabaseFailures = { insert?: (n: number) => boolean; update?: boolean; seen?: (call: "create" | "update") => void };

/**
 * A query chain (`insert(t).values(v).returning(…)`) that fails when it is awaited, as a real
 * query does when the database is down. Failing earlier, at `insert()`, would leave a rejected
 * promise no one awaits while the code under test fails on the chain instead.
 */
function failingQuery(message: string): unknown {
  const chain: unknown = new Proxy(() => chain, {
    get: (_target, property) =>
      property === "then" ? (_resolve: unknown, reject: (error: Error) => void) => reject(new Error(message)) : () => chain,
    apply: () => chain,
  });
  return chain;
}

/** `db`, with its n-th insert or every update failing as if the database were down; `seen` hears each one. */
function databaseFailing({ insert, update, seen }: DatabaseFailures): Db {
  let inserts = 0;
  return new Proxy(db, {
    get(target, property) {
      if (property === "insert") {
        seen?.("create");
        if (insert?.(++inserts)) return () => failingQuery("db down (create)");
      }
      if (property === "update") {
        seen?.("update");
        if (update) return () => failingQuery("db down (update)");
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

beforeEach(async () => {
  await cleanDatabase();
  await db.delete(lakeDeletions);
});
afterAll(async () => {
  await db.delete(lakeDeletions);
  await cleanDatabase();
});

describe("pruneLake on a store that cannot prove a deletion", () => {
  it("refuses before listing, recording or deleting anything", async () => {
    const t1 = await tenantKeeping(30);
    const store = new MemoryStore();
    await store.put(file(t1, "2026-07-01", "exec", "a"), new Uint8Array(4));
    store.assertDeletable = async () => {
      throw new LakeNotDeletableError("versioning Enabled");
    };
    await expect(pruneLake(db, store, NOW)).rejects.toThrow("versioning Enabled");
    expect(await deletions()).toHaveLength(0);
    expect(store.files.size).toBe(1);
    expect(store.deleted).toBe(false);
  });

  it("checks once per run, not per partition", async () => {
    const t1 = await tenantKeeping(30);
    const store = new MemoryStore();
    await store.put(file(t1, "2026-07-01", "exec", "a"), new Uint8Array(1));
    await store.put(file(t1, "2026-07-02", "exec", "b"), new Uint8Array(1));
    const check = vi.fn(async () => {});
    store.assertDeletable = check;
    await pruneLake(db, store, NOW);
    expect(check).toHaveBeenCalledTimes(1);
  });
});

describe("pruneLake against Postgres", () => {
  it("deletes the expired partitions of a tenant and records each one", async () => {
    const t1 = await tenantKeeping(90);
    const store = new MemoryStore();
    await store.put(file(t1, "2026-07-01", "exec", "a"), new Uint8Array(10));
    await store.put(file(t1, "2026-07-01", "connect", "b"), new Uint8Array(5));
    await store.put(file(t1, "2026-10-28"), new Uint8Array(7));
    const result = await pruneLake(db, store, NOW);
    expect(result).toMatchObject({ partitionsDeleted: 1, filesDeleted: 2, bytesDeleted: 15, notEmpty: 0, failedPartitions: 0, errors: [], orphanTenantPrefixes: 0 });
    expect(Array.from(store.files.keys())).toEqual([file(t1, "2026-10-28")]);
    const rows = await deletions();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tenantId: t1, date: "2026-07-01", objectCount: 2, bytes: BigInt(15), verifiedEmpty: true, runId: result.runId, deletedAt: NOW });
    expect(rows[0].manifestSha256).toBe(
      manifestHash([{ key: file(t1, "2026-07-01", "exec", "a"), size: 10 }, { key: file(t1, "2026-07-01", "connect", "b"), size: 5 }])
    );
  });

  it("applies each tenant's own retention", async () => {
    const short = await tenantKeeping(7);
    const long = await tenantKeeping(365);
    const store = new MemoryStore();
    await store.put(file(short, "2026-10-20"), new Uint8Array(1));
    await store.put(file(long, "2026-10-20"), new Uint8Array(1));
    await pruneLake(db, store, NOW);
    expect(Array.from(store.files.keys())).toEqual([file(long, "2026-10-20")]);
  });

  it("keeps nothing for a tenant at 0, today's partition included", async () => {
    const none = await tenantKeeping(0);
    const store = new MemoryStore();
    await store.put(file(none, "2026-10-29"), new Uint8Array(1));
    expect((await pruneLake(db, store, NOW)).partitionsDeleted).toBe(1);
    expect(store.files.size).toBe(0);
  });

  it("leaves a tenant prefix whose tenant does not exist, and counts it", async () => {
    const store = new MemoryStore();
    await store.put(file("ghost", "2020-01-01"), new Uint8Array(1));
    expect(await pruneLake(db, store, NOW)).toMatchObject({ orphanTenantPrefixes: 1, partitionsDeleted: 0 });
    expect(store.files.size).toBe(1);
    expect(await deletions()).toHaveLength(0);
  });

  it("does not touch a key that is not a lake partition", async () => {
    const t1 = await tenantKeeping(0);
    const store = new MemoryStore();
    await store.put("README.txt", new Uint8Array(1));
    await store.put(`tenant=${t1}/notes.txt`, new Uint8Array(1));
    await store.put(`tenant=${t1}/date=garbage/type=exec/f.parquet`, new Uint8Array(1));
    expect((await pruneLake(db, store, NOW)).partitionsDeleted).toBe(0);
    expect(store.files.size).toBe(3);
  });

  it("records what a partial delete really removed, and says the rest is still there", async () => {
    const t1 = await tenantKeeping(30);
    const store = new MemoryStore();
    const [a, b, c] = ["a", "b", "c"].map((n) => file(t1, "2026-07-01", "exec", n));
    for (const k of [a, b, c]) await store.put(k, new Uint8Array(4));
    store.stuck.add(b);
    const result = await pruneLake(db, store, NOW);
    expect(result).toMatchObject({ partitionsDeleted: 1, filesDeleted: 2, notEmpty: 1, failedPartitions: 1 });
    expect(result.errors[0]).toMatch(/AccessDenied/);
    expect(Array.from(store.files.keys())).toEqual([b]);
    const [row] = await deletions();
    expect(row).toMatchObject({ objectCount: 3, deletedCount: 2, failedCount: 1, verifiedEmpty: false });
    expect(row.error).toMatch(/AccessDenied/);
  });

  it("counts only the sizes of the files that went, not the planned total, when the delete was partial", async () => {
    const t1 = await tenantKeeping(30);
    const store = new MemoryStore();
    const [a, b] = ["a", "b"].map((n) => file(t1, "2026-07-01", "exec", n));
    await store.put(a, new Uint8Array(10));
    await store.put(b, new Uint8Array(3));
    store.stuck.add(a);
    const result = await pruneLake(db, store, NOW);
    expect(result).toMatchObject({ filesDeleted: 1, bytesDeleted: 3 });
    expect((await deletions())[0]).toMatchObject({ bytes: BigInt(13), deletedCount: 1 });
  });

  it("does not call a file the writer added meanwhile a failed deletion, and leaves it to the next run", async () => {
    const t1 = await tenantKeeping(30);
    const store = new MemoryStore();
    const [a, b] = ["a", "b"].map((n) => file(t1, "2026-07-01", "exec", n));
    await store.put(a, new Uint8Array(4));
    await store.put(b, new Uint8Array(6));
    const late = file(t1, "2026-07-01", "exec", "late");
    const del = store.delete.bind(store);
    store.delete = async (keys: string[]) => {
      const r = await del(keys);
      await store.put(late, new Uint8Array(9)); // a flush lands after the listing, before the check
      return r;
    };
    const result = await pruneLake(db, store, NOW);
    expect(result).toMatchObject({ partitionsDeleted: 1, filesDeleted: 2, bytesDeleted: 10, notEmpty: 0, failedPartitions: 0, errors: [] });
    expect((await deletions())[0]).toMatchObject({ objectCount: 2, deletedCount: 2, failedCount: 0, arrivedDuringDeletion: 1, verifiedEmpty: true, error: null });
    expect(Array.from(store.files.keys())).toEqual([late]);
    // The next run finds the newcomer as its own listing and deletes it.
    store.delete = del;
    const again = await pruneLake(db, store, NOW);
    expect(again).toMatchObject({ partitionsDeleted: 1, filesDeleted: 1, bytesDeleted: 9 });
    expect(store.files.size).toBe(0);
  });

  it("still records the deletion when the store throws partway, from what is really left", async () => {
    const t1 = await tenantKeeping(30);
    const store = new MemoryStore();
    for (const n of ["a", "b", "c", "d"]) await store.put(file(t1, "2026-07-01", "exec", n), new Uint8Array(1));
    store.throwAfter = 2;
    const result = await pruneLake(db, store, NOW);
    expect(result).toMatchObject({ filesDeleted: 2, notEmpty: 1, failedPartitions: 1 });
    const rows = await deletions();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ objectCount: 4, deletedCount: 2, failedCount: 2, verifiedEmpty: false, error: "connection reset" });
    expect(rows[0].completedAt).toBeInstanceOf(Date);
  });

  it("goes on to the next partition and tenant when one fails", async () => {
    const t1 = await tenantKeeping(30);
    const t2 = await tenantKeeping(30);
    const store = new MemoryStore();
    const stuck = file(t1, "2026-07-01", "exec", "stuck");
    await store.put(stuck, new Uint8Array(1));
    await store.put(file(t1, "2026-07-02"), new Uint8Array(1));
    await store.put(file(t2, "2026-07-01"), new Uint8Array(1));
    store.stuck.add(stuck);
    const result = await pruneLake(db, store, NOW);
    expect(result).toMatchObject({ partitionsDeleted: 2, notEmpty: 1, failedPartitions: 1 });
    expect(Array.from(store.files.keys())).toEqual([stuck]);
    expect(await deletions()).toHaveLength(3);
  });

  it("writes the intent before it deletes anything", async () => {
    const t1 = await tenantKeeping(30);
    const store = new MemoryStore();
    await store.put(file(t1, "2026-07-01"), new Uint8Array(3));
    const order: string[] = [];
    const realDelete = store.delete.bind(store);
    store.delete = async (keys) => { order.push("delete"); return realDelete(keys); };
    await pruneLake(databaseFailing({ seen: (call) => order.push(call) }), store, NOW);
    expect(order).toEqual(["create", "delete", "update"]);
  });

  it("deletes nothing for a partition whose intent could not be recorded, and carries on", async () => {
    const t1 = await tenantKeeping(30);
    const store = new MemoryStore();
    await store.put(file(t1, "2026-07-01"), new Uint8Array(1));
    await store.put(file(t1, "2026-07-02"), new Uint8Array(1));
    const result = await pruneLake(databaseFailing({ insert: (n) => n === 1 }), store, NOW);
    expect(result).toMatchObject({ partitionsDeleted: 1, failedPartitions: 1 });
    expect(result.errors[0]).toMatch(/not deleted, the audit row could not be written/);
    expect(Array.from(store.files.keys())).toEqual([file(t1, "2026-07-01")]);
    expect(await deletions()).toHaveLength(1);
  });

  it("leaves the intent row open (no completedAt) when completing it fails, and says so", async () => {
    const t1 = await tenantKeeping(30);
    const store = new MemoryStore();
    await store.put(file(t1, "2026-07-01"), new Uint8Array(1));
    const result = await pruneLake(databaseFailing({ update: true }), store, NOW);
    expect(result).toMatchObject({ failedPartitions: 1 });
    expect(result.errors[0]).toMatch(/could not be completed/);
    expect((await deletions())[0]).toMatchObject({ completedAt: null, objectCount: 1 });
    expect(store.files.size).toBe(0);
  });

  it("does not claim the prefix is empty when it cannot be listed afterwards", async () => {
    const t1 = await tenantKeeping(30);
    const store = new MemoryStore();
    await store.put(file(t1, "2026-07-01"), new Uint8Array(1));
    store.listThrowsAfterDelete = true;
    const result = await pruneLake(db, store, NOW);
    expect(result).toMatchObject({ notEmpty: 1, failedPartitions: 1 });
    const [row] = await deletions();
    expect(row).toMatchObject({ verifiedEmpty: false, deletedCount: 1, failedCount: null });
    expect(row.error).toMatch(/could not list/);
  });

  it("does nothing on an empty lake", async () => {
    expect(await pruneLake(db, new MemoryStore(), NOW)).toMatchObject({ partitionsDeleted: 0, filesDeleted: 0, bytesDeleted: 0 });
  });
});
