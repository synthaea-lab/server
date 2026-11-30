import { describe, expect, it } from "vitest";
import { needingAttention } from "@/lib/console/overview";
import { triageOrder } from "@/lib/cases/queue";

const at = (iso: string) => new Date(iso);

describe("triageOrder", () => {
  it("puts the most severe case first, and the newest first within a severity", () => {
    const cases = [
      { id: "low-new", severity: "low", createdAt: at("2026-11-29T10:00:00Z") },
      { id: "high-old", severity: "high", createdAt: at("2026-11-20T10:00:00Z") },
      { id: "critical", severity: "critical", createdAt: at("2026-11-01T10:00:00Z") },
      { id: "high-new", severity: "high", createdAt: at("2026-11-28T10:00:00Z") },
    ];
    expect(triageOrder(cases).map((c) => c.id)).toEqual(["critical", "high-new", "high-old", "low-new"]);
  });
  it("puts a severity it does not know after every known one, and leaves its input alone", () => {
    const cases = [
      { id: "odd", severity: "weird", createdAt: at("2026-11-29T10:00:00Z") },
      { id: "low", severity: "low", createdAt: at("2026-11-01T10:00:00Z") },
    ];
    expect(triageOrder(cases).map((c) => c.id)).toEqual(["low", "odd"]);
    expect(cases[0].id).toBe("odd");
  });
});

describe("needingAttention", () => {
  it("keeps silent and degraded hosts, in the order given", () => {
    const agents = [
      { id: "a", status: "silent" as const },
      { id: "b", status: "healthy" as const },
      { id: "c", status: "degraded" as const },
      { id: "d", status: "no_beacon" as const },
    ];
    expect(needingAttention(agents).map((a) => a.id)).toEqual(["a", "c"]);
  });
});
