/**
 * Whether a canary ring regressed against `prod`, the judgement behind the `check-ring-health`
 * auto-halt.
 *
 * False positives and detections are compared as rates per agent of the ring over the same
 * 24-hour window, never as raw counts: a canary ring is much smaller than prod, so its counts are
 * lower for no other reason, and comparing counts halted healthy canaries ("detections more than
 * 20 % below prod's" held for almost any of them). The denominator is every agent assigned to the
 * ring, because the detections counted are those of every agent assigned to it; agents that stop
 * reporting are judged by the silent-agent check, not by shrinking the denominator.
 */

/** A ring's health over the check's window, as the cron measures it. */
export type RingMetrics = {
  totalAgents: number;
  healthyAgents: number;
  silentAgents: number;
  silentRate: number;
  detectionCount: number;
  falsePositiveCount: number;
};

/** Auto-halt criteria (from the content-ring design). */
export const MAX_SILENT_RATE = 0.05;
export const MAX_FALSE_POSITIVE_RATE_INCREASE = 2.0;
export const MAX_DETECTION_RATE_DROP = 0.2;

/**
 * With no false positive in prod there is no rate to multiply, so a canary is judged on the
 * evidence alone: more than this many analyst-marked false positives in the window halts it.
 */
export const MAX_FALSE_POSITIVES_WITHOUT_BASELINE = 10;

/**
 * The fewest events a per-agent rate comparison rests on: the canary's own false positives for
 * the false-positive check, and the detections the canary would show at prod's rate for the
 * detection check. Below it a rate is noise (one false positive in a two-agent canary is not a
 * rate of 0.5 per agent), so the check makes no judgement. Provisional: chosen, not measured;
 * revisit with fleet data.
 */
export const MIN_EVENTS_FOR_RATE_COMPARISON = 5;

/** Events per agent of the ring. Only called for a ring with agents. */
export function perAgentRate(events: number, ring: RingMetrics): number {
  return events / ring.totalAgents;
}

/** The reason `canary` regressed against `baseline` (prod), or null when it did not. */
export function detectRegression(canary: RingMetrics, baseline: RingMetrics): string | null {
  // An empty ring has nothing to judge, and an empty prod has no rate to judge against.
  if (canary.totalAgents === 0 || baseline.totalAgents === 0) {
    return null;
  }
  return (
    silentRateRegression(canary) ??
    falsePositiveRegression(canary, baseline) ??
    detectionRateRegression(canary, baseline)
  );
}

function silentRateRegression(canary: RingMetrics): string | null {
  if (canary.silentRate <= MAX_SILENT_RATE) return null;
  return `Silent agent rate ${percent(canary.silentRate, 2)} exceeds threshold ${percent(MAX_SILENT_RATE, 0)}`;
}

function falsePositiveRegression(canary: RingMetrics, baseline: RingMetrics): string | null {
  if (baseline.falsePositiveCount === 0) {
    return falsePositiveSpikeWithoutBaseline(canary);
  }
  if (canary.falsePositiveCount < MIN_EVENTS_FOR_RATE_COMPARISON) return null;
  const canaryRate = perAgentRate(canary.falsePositiveCount, canary);
  const baselineRate = perAgentRate(baseline.falsePositiveCount, baseline);
  const increase = canaryRate / baselineRate;
  if (increase <= MAX_FALSE_POSITIVE_RATE_INCREASE) return null;
  return `FP rate increased ${increase.toFixed(2)}× (${perAgent(canaryRate)} vs baseline ${perAgent(baselineRate)})`;
}

function falsePositiveSpikeWithoutBaseline(canary: RingMetrics): string | null {
  if (canary.falsePositiveCount <= MAX_FALSE_POSITIVES_WITHOUT_BASELINE) return null;
  return `FP rate spike: ${canary.falsePositiveCount} FPs (baseline: 0)`;
}

function detectionRateRegression(canary: RingMetrics, baseline: RingMetrics): string | null {
  const baselineRate = perAgentRate(baseline.detectionCount, baseline);
  const detectionsExpectedAtBaselineRate = baselineRate * canary.totalAgents;
  // Also covers a prod with no detection: there is no rate to drop from.
  if (detectionsExpectedAtBaselineRate < MIN_EVENTS_FOR_RATE_COMPARISON) return null;
  const canaryRate = perAgentRate(canary.detectionCount, canary);
  const drop = 1 - canaryRate / baselineRate;
  if (drop <= MAX_DETECTION_RATE_DROP) return null;
  return `Detection rate dropped ${percent(drop, 0)} (${perAgent(canaryRate)} vs baseline ${perAgent(baselineRate)})`;
}

/** A per-agent rate as the halt reason and the SOC case show it. */
export function perAgent(rate: number): string {
  return `${rate.toFixed(2)}/agent`;
}

function percent(fraction: number, decimals: number): string {
  return `${(fraction * 100).toFixed(decimals)}%`;
}
