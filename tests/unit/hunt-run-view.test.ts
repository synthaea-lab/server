import { describe, expect, it } from "vitest";
import { countFloorLabel, isEventHunt, latestSampledRun, resultPredatesLatestRun, runCountLabel, sampleEventRows } from "@/lib/hunt/run-view";

const at = (iso: string) => new Date(iso);
const finished = (id: string, error: string | null = null) => ({ id, startedAt: at("2026-11-01T00:00:00Z"), finishedAt: at("2026-11-01T00:00:05Z"), error });
const inProgress = (id: string) => ({ id, startedAt: at("2026-11-02T00:00:00Z"), finishedAt: null, error: null });

describe("isEventHunt", () => {
  it("is true for a stored query over the event archive", () => {
    expect(isEventHunt({ kind: "events", version: 1, lastDays: 7 })).toBe(true);
  });

  it("is false for a detection query, and for a stored query that no longer parses", () => {
    expect(isEventHunt({ version: 1, lastHours: 24 })).toBe(false);
    expect(isEventHunt({ kind: "events", version: 99 })).toBe(false);
  });
});

describe("run counts", () => {
  it("marks a truncated count as a floor", () => {
    expect(countFloorLabel(1000, true)).toBe("1000+");
    expect(countFloorLabel(7, false)).toBe("7");
  });

  it("marks a count the oldest days are missing from with *", () => {
    expect(runCountLabel(7, { truncated: false, incomplete: true })).toBe("7 *");
    expect(runCountLabel(1000, { truncated: true, incomplete: true })).toBe("1000+ *");
    expect(runCountLabel(7, { truncated: false, incomplete: false })).toBe("7");
  });
});

describe("latestSampledRun", () => {
  it("is the latest finished run of an event hunt, skipping one still in progress", () => {
    const runs = [inProgress("now"), finished("last"), finished("older")];
    expect(latestSampledRun(runs, true)?.id).toBe("last");
  });

  it("is none when the latest finished run failed, rather than an older run's sample", () => {
    expect(latestSampledRun([finished("failed", "boom"), finished("older")], true)).toBeNull();
  });

  it("is none for a detection hunt, which samples no events", () => {
    expect(latestSampledRun([finished("last")], false)).toBeNull();
  });
});

describe("sampleEventRows", () => {
  it("reads stored rows as they are, and anything but a list as none", () => {
    const row = { type: "exec", timestamp: "2026-11-01T00:00:00Z", agentId: "a", comm: null, path: null, imagePath: null, daddr: null, query: null, sha256: null };
    expect(sampleEventRows([row])).toEqual([row]);
    expect(sampleEventRows(null)).toEqual([]);
    expect(sampleEventRows(undefined)).toEqual([]);
    expect(sampleEventRows({ rows: [] })).toEqual([]);
  });
});

describe("resultPredatesLatestRun", () => {
  const result = { startedAt: at("2026-11-01T00:00:00Z"), matchCount: 3, newMatchCount: 1 };

  it("is true when the numbers come from a run older than the newest one", () => {
    expect(resultPredatesLatestRun({ latest: inProgress("now"), result })).toBe(true);
  });

  it("is false when the newest run has the numbers, and when there are none", () => {
    expect(resultPredatesLatestRun({ latest: finished("last"), result })).toBe(false);
    expect(resultPredatesLatestRun({ latest: inProgress("now"), result: null })).toBe(false);
    expect(resultPredatesLatestRun({ latest: null, result: null })).toBe(false);
  });
});
