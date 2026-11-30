import { describe, expect, it } from "vitest";
import { statusActions } from "@/lib/cases/status-actions";

const offered = (status: string) => statusActions(status).map((action) => action.status);

describe("statusActions", () => {
  it("offers to start on an open case, and to close it either way", () => {
    expect(offered("open")).toEqual(["investigating", "resolved", "false_positive"]);
    expect(statusActions("open")[0].primary).toBe(true);
  });
  it("makes resolving the next step of a case under investigation", () => {
    expect(offered("investigating")).toEqual(["resolved", "false_positive"]);
    expect(statusActions("investigating")[0]).toMatchObject({ status: "resolved", primary: true });
  });
  it("only reopens a closed case", () => {
    expect(offered("resolved")).toEqual(["open"]);
    expect(offered("false_positive")).toEqual(["open"]);
  });
  it("lets a status it does not know be set to a known one", () => {
    expect(offered("weird")).toEqual(["investigating", "resolved", "false_positive"]);
  });
  it("marks one primary action at most", () => {
    for (const status of ["open", "investigating", "resolved", "false_positive"]) {
      expect(statusActions(status).filter((action) => action.primary).length).toBeLessThanOrEqual(1);
    }
  });
});
