import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parquetReadObjects } from "hyparquet";
import { FsLakeStore, assertSafeKey } from "@/lib/lake/store";
import { lakeStoreFromEnv } from "@/lib/lake/env";
import {
  OTHER_TYPE,
  dayOf,
  encodeParquet,
  eventSources,
  isPastRetention,
  lakeKey,
  lakeRow,
  typeSegment,
} from "@/lib/lake/writer";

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

describe("typeSegment", () => {
  it("keeps a plain event type", () => {
    expect(typeSegment("file_open")).toBe("file_open");
  });

  it("sends anything that could shape a path to 'other'", () => {
    for (const bad of ["../etc", "a/b", "Exec", "", "x".repeat(65), "exec ", "e\u0000x", 7, null, undefined, "-x", "9x"]) {
      expect(typeSegment(bad)).toBe(OTHER_TYPE);
    }
  });
});

describe("dayOf and lakeKey", () => {
  it("cuts the day in UTC", () => {
    expect(dayOf(new Date("2026-10-29T23:59:59.999Z"))).toBe("2026-10-29");
    expect(dayOf(new Date("2026-10-30T00:00:00.000Z"))).toBe("2026-10-30");
  });

  it("lays out tenant, date, type and file", () => {
    expect(lakeKey("t1", "2026-10-29", "exec", "abc")).toBe("tenant=t1/date=2026-10-29/type=exec/abc.parquet");
  });
});

describe("lakeRow", () => {
  it("takes the typed columns and keeps the whole event", () => {
    const row = lakeRow("agent-1", exec(), RECEIVED);
    expect(row).toMatchObject({ agentId: "agent-1", comm: "bash", imagePath: "/usr/bin/curl", sha256: SHA, path: null, daddr: null, query: null });
    expect(row.at).toEqual(RECEIVED);
    expect(JSON.parse(row.event)).toEqual(exec());
  });

  it("dates a far-future or missing stamp at the time of receipt", () => {
    const future = lakeRow("a", exec({ meta: { timestamp_ns: NS(RECEIVED) + 3 * 86_400_000 * 1_000_000 } }), RECEIVED);
    const missing = lakeRow("a", { type: "exec" }, RECEIVED);
    expect(future.at).toEqual(RECEIVED);
    expect(missing.at).toEqual(RECEIVED);
  });

  it("drops a value that is not a hash from the hash column and bounds a long path", () => {
    expect(lakeRow("a", exec({ sha256: "not-a-hash" }), RECEIVED).sha256).toBeNull();
    expect(lakeRow("a", exec({ path: "/x".repeat(2000) }), RECEIVED).path).toHaveLength(1024);
  });
});

describe("eventSources", () => {
  it("returns each event's text exactly, whitespace between events aside", () => {
    expect(eventSources('{"events":[ {"a":1} , {"b":[1,2]},"s", 3 ]}')).toEqual(['{"a":1}', '{"b":[1,2]}', '"s"', "3"]);
  });

  it("keeps an integer above 2^53 that JSON.parse would round", () => {
    const text = '{"type":"exec","meta":{"timestamp_ns":1793287944852336852}}';
    expect(JSON.stringify(JSON.parse(text))).not.toBe(text);
    expect(eventSources(`{"events":[${text}]}`)).toEqual([text]);
  });

  it("is not fooled by brackets, commas, quotes and escapes inside strings", () => {
    const text = '{"type":"x","query":"a]},[{\\"\\\\"}';
    expect(eventSources(`{"events":[${text},{"type":"y"}]}`)).toEqual([text, '{"type":"y"}']);
  });

  it("ignores an events key that is nested, and takes the last top-level one like JSON.parse", () => {
    expect(eventSources('{"meta":{"events":[1]},"events":[{"a":1}]}')).toEqual(['{"a":1}']);
    expect(eventSources('{"events":[1],"events":[2,3]}')).toEqual(["2", "3"]);
  });

  it("is null without a top-level events array, and empty for an empty one", () => {
    expect(eventSources('{"other":[1]}')).toBeNull();
    expect(eventSources('{"events":{}}')).toBeNull();
    expect(eventSources('{"events":[]}')).toEqual([]);
  });

  it("agrees with JSON.parse on the number and order of the elements", () => {
    const body = JSON.stringify({ x: "[", events: [{ type: "a", n: [1, { m: "}," }] }, "q\"", 5, null, [], {}], z: { events: 1 } });
    expect(eventSources(body)!.map((t) => JSON.parse(t))).toEqual(JSON.parse(body).events);
  });
});

describe("encodeParquet", () => {
  it("writes a file a reader gets the rows back from, nulls included", async () => {
    const rows = [lakeRow("agent-1", exec(), RECEIVED), lakeRow("agent-1", { type: "dns_query", query: "example.com", meta: { comm: "curl", timestamp_ns: NS(RECEIVED) } }, RECEIVED)];
    const back = await readParquet(encodeParquet(rows));
    expect(back).toHaveLength(2);
    expect(back[0]).toMatchObject({ agent_id: "agent-1", comm: "bash", image_path: "/usr/bin/curl", sha256: SHA, query: null });
    expect(back[1]).toMatchObject({ comm: "curl", query: "example.com", sha256: null });
    expect(JSON.parse(back[0].event as string).type).toBe("exec");
    expect(new Date(back[0].ts as Date)).toEqual(RECEIVED);
  });
});

describe("FsLakeStore", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "lake-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("creates the directories and writes the bytes", async () => {
    await new FsLakeStore(dir).put("tenant=t/date=2026-10-29/type=exec/f.parquet", new Uint8Array([1, 2, 3]));
    expect(Array.from(await readFile(path.join(dir, "tenant=t/date=2026-10-29/type=exec/f.parquet")))).toEqual([1, 2, 3]);
  });

  it("replaces a file written twice and leaves no temporary file", async () => {
    const store = new FsLakeStore(dir);
    await store.put("t/f.parquet", new Uint8Array([1]));
    await store.put("t/f.parquet", new Uint8Array([2]));
    expect(Array.from(await readFile(path.join(dir, "t/f.parquet")))).toEqual([2]);
    expect(await readdir(path.join(dir, "t"))).toEqual(["f.parquet"]);
  });

  it("refuses a key that could leave the root", async () => {
    const store = new FsLakeStore(dir);
    for (const bad of ["../x", "a/../../x", "/abs", "a//b", "a/./b", "", "a b", "a\\b", "a\u0000b"]) {
      await expect(store.put(bad, new Uint8Array([1]))).rejects.toThrow(/Unsafe lake key/);
      expect(() => assertSafeKey(bad)).toThrow();
    }
  });
});

describe("lakeStoreFromEnv", () => {
  it("is off unless LAKE_DIR is set and non-empty", () => {
    expect(lakeStoreFromEnv({})).toBeNull();
    expect(lakeStoreFromEnv({ LAKE_DIR: "" })).toBeNull();
    expect(lakeStoreFromEnv({ LAKE_DIR: "/data/lake" })).toBeInstanceOf(FsLakeStore);
  });
});

describe("isPastRetention", () => {
  const now = new Date("2026-10-30T15:00:00Z");
  it("is true from the day that is `retentionDays` old, as the retention job counts it", () => {
    expect(isPastRetention("2026-07-31", 90, now)).toBe(true); // 91 days
    expect(isPastRetention("2026-08-01", 90, now)).toBe(true); // 90 days: deleted at the next run
    expect(isPastRetention("2026-08-02", 90, now)).toBe(false); // 89 days
    expect(isPastRetention("2026-10-30", 0, now)).toBe(true);
  });
  it("is false for today, a future day and an unparseable day", () => {
    expect(isPastRetention("2026-10-30", 1, now)).toBe(false);
    expect(isPastRetention("2026-11-02", 90, now)).toBe(false);
    expect(isPastRetention("not-a-day", 0, now)).toBe(false);
  });
});
