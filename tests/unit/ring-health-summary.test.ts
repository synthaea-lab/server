import { describe, expect, it } from "vitest";
import { ringHealthSummary } from "@/lib/fleet/ring-health";

describe("ringHealthSummary", () => {
  it("reports an empty ring as healthy with no silent agent", () => {
    expect(ringHealthSummary({ totalAgents: 0, healthyAgents: 0 })).toEqual({
      silentAgents: 0,
      silentRate: 0,
      healthStatus: "healthy",
    });
  });

  it.each([
    [100, 98, "healthy"],
    [100, 97, "degraded"],
    [100, 95, "degraded"],
    [100, 94, "unhealthy"],
  ])("judges %i agents with %i heartbeating %s", (totalAgents, healthyAgents, healthStatus) => {
    expect(ringHealthSummary({ totalAgents, healthyAgents }).healthStatus).toBe(healthStatus);
  });

  it("rounds the reported share to two decimals but judges the exact one", () => {
    // 1 of 49 silent is 0.0204: over the degraded bar, reported as 0.02.
    expect(ringHealthSummary({ totalAgents: 49, healthyAgents: 48 })).toEqual({
      silentAgents: 1,
      silentRate: 0.02,
      healthStatus: "degraded",
    });
  });
});
