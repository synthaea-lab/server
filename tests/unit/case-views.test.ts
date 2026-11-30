import { describe, expect, it } from "vitest";
import { caseView, countByView } from "@/lib/cases/case-views";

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

describe("countByView", () => {
  it("adds the stored statuses into each view, an unknown status counting in all only", () => {
    expect(countByView({ open: 2, investigating: 1, resolved: 4, false_positive: 1, weird: 3 })).toEqual({
      open: 3,
      closed: 5,
      all: 11,
    });
    expect(countByView({})).toEqual({ open: 0, closed: 0, all: 0 });
  });
});
