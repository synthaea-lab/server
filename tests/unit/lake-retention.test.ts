import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FsLakeStore } from "@/lib/lake/store";
import { ageInDays, isExpired, manifestHash } from "@/lib/lake/retention";

const NOW = new Date(Date.UTC(2026, 9, 29, 15, 30, 0));
const file = (tenant: string, date: string, type = "exec", name = "f") => `tenant=${tenant}/date=${date}/type=${type}/${name}.parquet`;

describe("ageInDays and isExpired", () => {
  it("counts whole UTC days to today, whatever the time of day", () => {
    expect(ageInDays("2026-10-29", NOW)).toBe(0);
    expect(ageInDays("2026-10-28", new Date(Date.UTC(2026, 9, 29, 0, 0, 0)))).toBe(1);
    expect(ageInDays("2026-07-31", NOW)).toBe(90);
    expect(ageInDays("2026-10-30", NOW)).toBe(-1);
  });

  it("expires a partition once it is retentionDays old, and not a day before", () => {
    expect(isExpired("2026-08-01", 90, NOW)).toBe(false); // 89 days
    expect(isExpired("2026-07-31", 90, NOW)).toBe(true); // 90 days
  });

  it("keeps nothing at 0 retention, today included, but never a future date by mistake of age", () => {
    expect(isExpired("2026-10-29", 0, NOW)).toBe(true);
    expect(isExpired("2026-10-30", 0, NOW)).toBe(false);
  });

  it("never expires a date that does not parse", () => {
    for (const bad of ["", "not-a-date", "2026-13-45", "2026-1-1"]) expect(isExpired(bad, 0, NOW)).toBe(false);
  });
});

describe("manifestHash", () => {
  it("is the same whatever the listing order, and changes with a name or a size", () => {
    const a = { key: "k1", size: 1 };
    const b = { key: "k2", size: 2 };
    expect(manifestHash([a, b])).toBe(manifestHash([b, a]));
    expect(manifestHash([a, b])).not.toBe(manifestHash([a, { key: "k2", size: 3 }]));
    expect(manifestHash([a, b])).not.toBe(manifestHash([a, { key: "k3", size: 2 }]));
  });
});

describe("FsLakeStore list and delete", () => {
  let dir: string;
  let store: FsLakeStore;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "lake-ret-"));
    store = new FsLakeStore(dir);
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("lists files under a prefix with their sizes, sorted, and nothing for a missing prefix", async () => {
    await store.put(file("t1", "2026-10-01", "exec", "b"), new Uint8Array(3));
    await store.put(file("t1", "2026-10-01", "connect", "a"), new Uint8Array(5));
    await store.put(file("t2", "2026-10-01"), new Uint8Array(1));
    expect(await store.list("tenant=t1/")).toEqual([
      { key: "tenant=t1/date=2026-10-01/type=connect/a.parquet", size: 5 },
      { key: "tenant=t1/date=2026-10-01/type=exec/b.parquet", size: 3 },
    ]);
    expect((await store.list("")).length).toBe(3);
    expect(await store.list("tenant=nobody/")).toEqual([]);
  });

  it("does not list a file still being written", async () => {
    await store.put(file("t1", "2026-10-01"), new Uint8Array(1));
    const { writeFile } = await import("node:fs/promises");
    await writeFile(path.join(dir, "tenant=t1/date=2026-10-01/type=exec/g.parquet.tmp-123"), "x");
    expect((await store.list("tenant=t1/")).map((f) => f.key)).toEqual([file("t1", "2026-10-01")]);
  });

  it("does not let a prefix match half a segment", async () => {
    await store.put(file("t1", "2026-10-01"), new Uint8Array(1));
    await store.put(file("t10", "2026-10-01"), new Uint8Array(1));
    expect((await store.list("tenant=t1/")).map((f) => f.key)).toEqual([file("t1", "2026-10-01")]);
  });

  it("deletes the files and the directories they leave empty, and tolerates a file already gone", async () => {
    const k = file("t1", "2026-10-01");
    await store.put(k, new Uint8Array(1));
    await store.put(file("t1", "2026-10-02"), new Uint8Array(1));
    expect(await store.delete([k, k])).toEqual({ deleted: [k, k], failed: [] });
    expect(await store.list("tenant=t1/date=2026-10-01/")).toEqual([]);
    expect(await readdir(path.join(dir, "tenant=t1"))).toEqual(["date=2026-10-02"]);
  });

  it("reports a file it cannot remove instead of throwing, and goes on to the others", async () => {
    const { mkdir } = await import("node:fs/promises");
    const good = file("t1", "2026-10-01", "exec", "good");
    await store.put(good, new Uint8Array(1));
    // A directory where a file is expected: unlink refuses it, which stands in for any removal error.
    const bad = file("t1", "2026-10-01", "exec", "bad");
    await mkdir(path.join(dir, bad), { recursive: true });
    const result = await store.delete([bad, good]);
    expect(result.deleted).toEqual([good]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].key).toBe(bad);
  });

  it("refuses to delete or list a key that could leave the root", async () => {
    await expect(store.delete(["../x"])).rejects.toThrow(/Unsafe lake key/);
    await expect(store.list("../")).rejects.toThrow(/Unsafe lake key/);
  });
});
