import { describe, expect, it } from "vitest";
import { spreadOrder } from "@/lib/cases/spread";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 9, minute));

describe("spreadOrder", () => {
  it("lists each host once, in the order the shared entity first showed on it, with its worst severity", () => {
    const hosts = spreadOrder([
      { agentId: "b", timestamp: at(5), severity: "medium", caseId: null },
      { agentId: "a", timestamp: at(1), severity: "low", caseId: "c-a" },
      { agentId: "b", timestamp: at(9), severity: "critical", caseId: "c-b" },
      { agentId: "a", timestamp: at(3), severity: "high", caseId: null },
    ]);
    expect(hosts).toEqual([
      { agentId: "a", first: at(1), last: at(3), detections: 2, worst: "high", caseId: "c-a" },
      { agentId: "b", first: at(5), last: at(9), detections: 2, worst: "critical", caseId: "c-b" },
    ]);
  });
  it("is empty without detections", () => {
    expect(spreadOrder([])).toEqual([]);
  });
});
