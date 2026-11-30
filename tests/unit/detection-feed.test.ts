import { describe, expect, it } from "vitest";
import { feedFilter, feedHref } from "@/lib/detections/feed";
import { detectionTitle } from "@/lib/detections/view";

describe("feedFilter", () => {
  it("reads a severity, the ungrouped flag and a page start from the query string", () => {
    expect(feedFilter({ severity: "high", ungrouped: "1", after: "d-42" })).toEqual({ severity: "high", ungrouped: true, after: "d-42" });
  });
  it("leaves out what it does not understand instead of failing", () => {
    expect(feedFilter({ severity: "urgent", ungrouped: "yes", after: "" })).toEqual({ severity: null, ungrouped: false, after: null });
    expect(feedFilter({ severity: ["high", "low"] })).toEqual({ severity: null, ungrouped: false, after: null });
  });
});

describe("feedHref", () => {
  it("is the bare page without a filter, and a link that reads back to the same filter otherwise", () => {
    expect(feedHref({ severity: null, ungrouped: false, after: null })).toBe("/console/detections");
    const filter = { severity: "critical" as const, ungrouped: true, after: "d-42" };
    const query = Object.fromEntries(new URL(feedHref(filter), "http://x").searchParams);
    expect(feedFilter(query)).toEqual(filter);
  });
});

describe("detectionTitle", () => {
  it("reads the rule title a structured detection carries, cut to its limit", () => {
    expect(detectionTitle({ title: "LSASS memory dump" })).toBe("LSASS memory dump");
    expect(detectionTitle({ title: "x".repeat(500) })).toHaveLength(200);
  });
  it("is null for an older agent's detection, or a title that is not text", () => {
    expect(detectionTitle({})).toBeNull();
    expect(detectionTitle({ title: 3 })).toBeNull();
    expect(detectionTitle(null)).toBeNull();
  });
});
