import { describe, expect, it } from "vitest";
import { detectRegression, type RingMetrics } from "@/lib/content/ring-regression";

/** A ring of `agents` healthy agents with the given 24-hour counts. */
function ring(agents: number, counts: { detections?: number; falsePositives?: number } = {}): RingMetrics {
  return {
    totalAgents: agents,
    healthyAgents: agents,
    silentAgents: 0,
    silentRate: 0,
    detectionCount: counts.detections ?? 0,
    falsePositiveCount: counts.falsePositives ?? 0,
  };
}

const PROD = ring(1000, { detections: 10_000, falsePositives: 100 });

describe("detectRegression compares rates per agent, not counts", () => {
  it("does not halt a small canary with fewer detections than prod but the same rate per agent", () => {
    expect(detectRegression(ring(50, { detections: 500, falsePositives: 5 }), PROD)).toBeNull();
  });

  it("does not halt a canary whose false-positive rate per agent is exactly twice prod's", () => {
    expect(detectRegression(ring(50, { detections: 500, falsePositives: 10 }), PROD)).toBeNull();
  });

  it("halts a canary whose false-positive rate per agent is more than twice prod's", () => {
    expect(detectRegression(ring(50, { detections: 500, falsePositives: 11 }), PROD)).toBe(
      "FP rate increased 2.20× (0.22/agent vs baseline 0.10/agent)"
    );
  });

  it("halts a canary whose detection rate per agent is more than 20 % below prod's", () => {
    expect(detectRegression(ring(50, { detections: 390 }), PROD)).toBe(
      "Detection rate dropped 22% (7.80/agent vs baseline 10.00/agent)"
    );
  });

  it("does not halt a canary whose detection rate per agent dropped exactly 20 %", () => {
    expect(detectRegression(ring(50, { detections: 400 }), PROD)).toBeNull();
  });

  it("halts a canary with more silent agents than the threshold, before comparing rates", () => {
    const canary = { ...ring(20, { detections: 0 }), healthyAgents: 18, silentAgents: 2, silentRate: 0.1 };

    expect(detectRegression(canary, PROD)).toBe("Silent agent rate 10.00% exceeds threshold 5%");
  });
});

describe("detectRegression makes no judgement on too little evidence", () => {
  it("makes no judgement on a canary ring with no agents", () => {
    expect(detectRegression(ring(0), PROD)).toBeNull();
  });

  it("makes no judgement when prod has no agents to take a baseline from", () => {
    expect(detectRegression(ring(10, { falsePositives: 50 }), ring(0))).toBeNull();
  });

  it("does not take a single false positive in a two-agent canary as a stable rate", () => {
    expect(detectRegression(ring(2, { detections: 20, falsePositives: 1 }), PROD)).toBeNull();
  });

  it("judges a false-positive rate once the canary has the minimum number of false positives", () => {
    expect(detectRegression(ring(2, { detections: 20, falsePositives: 5 }), PROD)).toBe(
      "FP rate increased 25.00× (2.50/agent vs baseline 0.10/agent)"
    );
  });

  it("does not judge a detection drop when the canary would show too few detections at prod's rate", () => {
    const quietProd = ring(1000, { detections: 1000 });

    expect(detectRegression(ring(4, { detections: 0 }), quietProd)).toBeNull();
  });

  it("judges a detection drop once the canary would show the minimum number of detections at prod's rate", () => {
    const quietProd = ring(1000, { detections: 1000 });

    expect(detectRegression(ring(5, { detections: 0 }), quietProd)).toBe(
      "Detection rate dropped 100% (0.00/agent vs baseline 1.00/agent)"
    );
  });

  it("does not judge a detection drop when prod has no detection", () => {
    expect(detectRegression(ring(50), ring(1000))).toBeNull();
  });

  it("halts a canary with more than ten false positives when prod has none, there being no rate to multiply", () => {
    expect(detectRegression(ring(50, { falsePositives: 11 }), ring(1000))).toBe("FP rate spike: 11 FPs (baseline: 0)");
  });

  it("does not halt a canary with ten false positives when prod has none", () => {
    expect(detectRegression(ring(50, { falsePositives: 10 }), ring(1000))).toBeNull();
  });
});
