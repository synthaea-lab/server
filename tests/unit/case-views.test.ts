import { describe, expect, it } from "vitest";
import { caseView } from "@/lib/cases/case-views";
import { queueCounts, queueHref } from "@/lib/cases/queue";

describe("caseView", () => {
  it("opens on the cases still waiting for a person", () => {
    expect(caseView(undefined).key).toBe("open");
    expect(caseView("open").statuses).toEqual(["open", "investigating"]);
  });
  it("names the closed cases and all of them, and falls back to open on anything else", () => {
    expect(caseView("closed").statuses).toEqual(["resolved", "false_positive"]);
    expect(caseView("all").statuses).toBeNull();
    expect(caseView("bogus").key).toBe("open");
    expect(caseView(["closed", "all"]).key).toBe("open");
  });
});

describe("queueCounts", () => {
  it("adds the stored statuses of both kinds into each view, an unknown status counting in all only", () => {
    const byStatus = [
      { status: "open", count: 2 },
      { status: "investigating", count: 1 },
      { status: "resolved", count: 4 },
      { status: "false_positive", count: 1 },
      { status: "weird", count: 3 },
      { status: "open", count: 1 },
    ];
    expect(queueCounts(byStatus)).toEqual({ open: 4, closed: 5, all: 12 });
    expect(queueCounts([])).toEqual({ open: 0, closed: 0, all: 0 });
  });
});

describe("queueHref", () => {
  it("is the bare page for the open view with nothing chosen, and names the view and the row otherwise", () => {
    expect(queueHref("open", null)).toBe("/console/cases");
    expect(queueHref("closed", { kind: "case", id: "c1" })).toBe("/console/cases?view=closed&case=c1");
    expect(queueHref("open", { kind: "fleet_case", id: "f1" })).toBe("/console/cases?fleet=f1");
  });
});
