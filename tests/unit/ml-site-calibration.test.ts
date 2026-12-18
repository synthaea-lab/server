import { describe, expect, it } from "vitest";
import {
  aggregateProcessMinScores,
  calibrateSiteThreshold,
  canonicalSiteCalibrationManifest,
  conservativeFpBudget,
  linearPercentile,
  signSiteCalibrationManifest,
  verifySiteCalibrationManifest,
  type ProcessScoreSample,
} from "@/lib/content/ml-site-calibration";
import { signerFromSeed, TEST_SNAPSHOT_SEED } from "@/lib/content/snapshot-manifest";

describe("ml-site-calibration", () => {
  it("reduces snapshots to the minimum score per (hostId, pid, generation) and drops non-finite values", () => {
    const samples: ProcessScoreSample[] = [
      { hostId: "h1", pid: 10, generation: 1, score: 0.08 },
      { hostId: "h1", pid: 10, generation: 1, score: -0.02 },
      { hostId: "h1", pid: 10, generation: 1, score: 0.04 },
      { hostId: "h1", pid: 10, generation: 2, score: 0.05 },
      { hostId: "h2", pid: 10, generation: 1, score: -0.01 },
      { hostId: "h2", pid: 99, generation: 1, score: Number.NaN },
      { hostId: "h2", pid: 98, generation: 1, score: Number.POSITIVE_INFINITY },
    ];
    expect(aggregateProcessMinScores(samples)).toEqual([-0.02, 0.05, -0.01]);
  });

  it("matches Python conservative_fp_budget formula", () => {
    // n=5743, alpha=0.005, n_eff=5743/8=717.875, margin=1.96*sqrt(0.005*0.995/717.875) ~= 0.005161
    // alpha_safe = max(0.00125, 0.005 - 0.005161) = 0.00125 -> effective budget = 1.25
    expect(conservativeFpBudget(5.0, 1000.0, 5743)).toBeCloseTo(1.25, 6);
    // Larger sample (n=44031) stays above the 0.25*alpha floor (~3.1365)
    expect(conservativeFpBudget(5.0, 1000.0, 44031)).toBeCloseTo(3.136547, 5);
  });

  it("computes linear percentiles matching numpy.percentile", () => {
    expect(linearPercentile([10, 20, 30, 40, 50], 0)).toBe(10);
    expect(linearPercentile([10, 20, 30, 40, 50], 50)).toBe(30);
    expect(linearPercentile([10, 20, 30, 40, 50], 25)).toBe(20);
    expect(linearPercentile([10, 20, 30, 40, 50], 10)).toBeCloseTo(14, 10);
  });

  it("enforces host coverage, minimum process count, and safety threshold bounds", () => {
    const singleHost: ProcessScoreSample[] = Array.from({ length: 600 }, (_, i) => ({
      hostId: "h1",
      pid: i,
      generation: 1,
      score: 0.05,
    }));
    expect(calibrateSiteThreshold(singleHost).status).toBe("skipped");

    const tooFewProcs: ProcessScoreSample[] = Array.from({ length: 100 }, (_, i) => ({
      hostId: i % 2 === 0 ? "h1" : "h2",
      pid: i,
      generation: 1,
      score: 0.05,
    }));
    expect(calibrateSiteThreshold(tooFewProcs).status).toBe("skipped");

    const poisoned: ProcessScoreSample[] = Array.from({ length: 600 }, (_, i) => ({
      hostId: i % 2 === 0 ? "h1" : "h2",
      pid: i,
      generation: 1,
      score: -2.0,
    }));
    expect(calibrateSiteThreshold(poisoned).status).toBe("skipped");
  });

  it("calibrates a multi-host site conservatively and signs/verifies the manifest", async () => {
    const samples: ProcessScoreSample[] = [];
    for (let i = 0; i < 1000; i++) {
      const hostId = i % 2 === 0 ? "h1" : "h2";
      // Spread benign process min-scores linearly from -0.05 to +0.15; add a higher second snapshot.
      const minScore = -0.05 + (i / 999) * 0.2;
      samples.push({ hostId, pid: i, generation: 1, score: minScore + 0.03 });
      samples.push({ hostId, pid: i, generation: 1, score: minScore });
    }

    const res = calibrateSiteThreshold(samples, {}, 1_797_345_000);
    expect(res.status).toBe("calibrated");
    if (res.status !== "calibrated") return;
    expect(res.processCount).toBe(1000);
    expect(res.hostsCovered).toBe(2);
    expect(res.threshold).toBeLessThan(-0.045);

    const signer = signerFromSeed(TEST_SNAPSHOT_SEED);
    const signed = await signSiteCalibrationManifest(
      {
        schema_version: 2,
        kind: "ml-site-threshold",
        tenant_id: "tenant-alpha",
        model_family: "correlation-gbm-linux",
        model_version: "0.1.0",
        threshold: res.threshold,
        fp_budget_per_endpoint_day: res.effectiveFpBudget,
        benign_baseline_rate: 1000.0,
        process_count: res.processCount,
        hosts_covered: res.hostsCovered,
        calibrated_at: res.calibratedAt,
      },
      signer
    );

    expect(verifySiteCalibrationManifest(signed, signer.publicKey())).toBe(true);
    // Exact canonical JSON golden matching Rust `SiteCalibrationManifest::canonical_bytes()`.
    const goldenCanonical = [
      "{",
      '  "benign_baseline_rate": 1000,',
      '  "calibrated_at": 1797336000,',
      '  "fp_budget_per_endpoint_day": 5,',
      '  "hosts_covered": 3,',
      '  "kind": "ml-site-threshold",',
      '  "model_family": "correlation-gbm-linux",',
      '  "model_version": "0.3.0",',
      '  "process_count": 1200,',
      '  "schema_version": 2,',
      '  "signature": "",',
      '  "tenant_id": "tenant-alpha",',
      '  "threshold": -0.0412',
      "}",
    ].join("\n");
    expect(
      canonicalSiteCalibrationManifest({
        schema_version: 2,
        kind: "ml-site-threshold",
        tenant_id: "tenant-alpha",
        model_family: "correlation-gbm-linux",
        model_version: "0.3.0",
        threshold: -0.0412,
        fp_budget_per_endpoint_day: 5.0,
        benign_baseline_rate: 1000.0,
        process_count: 1200,
        hosts_covered: 3,
        calibrated_at: 1_797_336_000,
      })
    ).toBe(goldenCanonical);
    // Tampering with threshold or tenant_id invalidates the Ed25519 signature.
    expect(
      verifySiteCalibrationManifest({ ...signed, threshold: signed.threshold + 0.01 }, signer.publicKey())
    ).toBe(false);
    expect(
      verifySiteCalibrationManifest({ ...signed, tenant_id: "tenant-beta" }, signer.publicKey())
    ).toBe(false);
  });

  it("resists single-host poisoning via per-host minimum, median aggregation, and max drift bounds", () => {
    // 1 host with 550 procs + 1 host with 5 procs fails minProcessesPerHost (default 50).
    const unbalanced: ProcessScoreSample[] = [
      ...Array.from({ length: 550 }, (_, i) => ({ hostId: "h1", pid: i + 1, generation: 1, score: 0.05 })),
      ...Array.from({ length: 5 }, (_, i) => ({ hostId: "h2", pid: i + 1, generation: 1, score: 0.05 })),
    ];
    expect(calibrateSiteThreshold(unbalanced).status).toBe("skipped");

    // 3 hosts: 2 clean hosts around -0.02..+0.10, 1 compromised host flooding 1000 poisoned -0.45 scores.
    // Median of per-host thresholds ignores the compromised host completely.
    const withPoisonedHost: ProcessScoreSample[] = [
      ...Array.from({ length: 300 }, (_, i) => ({ hostId: "clean-1", pid: i + 1, generation: 1, score: -0.02 + (i / 300) * 0.12 })),
      ...Array.from({ length: 300 }, (_, i) => ({ hostId: "clean-2", pid: i + 1, generation: 1, score: -0.025 + (i / 300) * 0.12 })),
      ...Array.from({ length: 1000 }, (_, i) => ({ hostId: "compromised", pid: i + 1, generation: 1, score: -0.45 })),
    ];
    const medianRes = calibrateSiteThreshold(withPoisonedHost, { defaultThreshold: -0.02034 });
    expect(medianRes.status).toBe("calibrated");
    if (medianRes.status === "calibrated") {
      expect(medianRes.hostsCovered).toBe(3);
      expect(medianRes.threshold).toBeGreaterThan(-0.03);
    }

    // With 2 hosts and 1 compromised host, median([t0, t1, defaultThreshold]) keeps the result
    // bounded between the clean host and defaultThreshold — even on opposite sides or out of bounds.
    const twoHostsOnePoisoned: ProcessScoreSample[] = [
      ...Array.from({ length: 300 }, (_, i) => ({ hostId: "clean-1", pid: i + 1, generation: 1, score: -0.02 + (i / 300) * 0.12 })),
      ...Array.from({ length: 300 }, (_, i) => ({ hostId: "compromised", pid: i + 1, generation: 1, score: i < 10 ? -0.45 : -0.02 + (i / 300) * 0.12 })),
    ];
    const twoHostRes = calibrateSiteThreshold(twoHostsOnePoisoned, { defaultThreshold: -0.02034 });
    expect(twoHostRes.status).toBe("calibrated");
    if (twoHostRes.status === "calibrated") {
      expect(twoHostRes.hostsCovered).toBe(2);
      expect(twoHostRes.threshold).toBeGreaterThan(-0.03);
    }

    // Opposite-side attack: clean host at +0.04 above default, attacker at -0.0399 below default
    // -> median([+0.01966, -0.06024, -0.02034]) == defaultThreshold (-0.02034), never negative shift.
    const oppositeSide: ProcessScoreSample[] = [
      ...Array.from({ length: 300 }, (_, i) => ({ hostId: "clean", pid: i + 1, generation: 1, score: 0.01966 })),
      ...Array.from({ length: 300 }, (_, i) => ({ hostId: "attacker", pid: i + 1, generation: 1, score: -0.06024 })),
    ];
    const oppRes = calibrateSiteThreshold(oppositeSide, { defaultThreshold: -0.02034 });
    expect(oppRes.status).toBe("calibrated");
    if (oppRes.status === "calibrated") {
      expect(oppRes.threshold).toBeCloseTo(-0.02034, 5);
    }

    // Out-of-bounds clean host (-0.08 below default) + opposite-side attacker (+0.0499 above default)
    // -> clamps to defaultThreshold rather than letting the attacker push it +0.0499 above default.
    const outOfBoundsClean: ProcessScoreSample[] = [
      ...Array.from({ length: 300 }, (_, i) => ({ hostId: "clean", pid: i + 1, generation: 1, score: -0.10034 })),
      ...Array.from({ length: 300 }, (_, i) => ({ hostId: "attacker", pid: i + 1, generation: 1, score: 0.02956 })),
    ];
    const oobRes = calibrateSiteThreshold(outOfBoundsClean, { defaultThreshold: -0.02034 });
    expect(oobRes.status).toBe("calibrated");
    if (oobRes.status === "calibrated") {
      expect(oobRes.threshold).toBeCloseTo(-0.02034, 5);
    }

    // Invalid bounds fail closed (NaN defaultThreshold, inverted min/max).
    expect(
      calibrateSiteThreshold(twoHostsOnePoisoned, { defaultThreshold: Number.NaN }).status
    ).toBe("skipped");
    expect(
      calibrateSiteThreshold(twoHostsOnePoisoned, { minThreshold: 0.1, maxThreshold: -0.1 }).status
    ).toBe("skipped");

    // Even with 2 hosts, drift exceeding ±0.05 from defaultThreshold fails closed.
    const excessiveDrift: ProcessScoreSample[] = Array.from({ length: 600 }, (_, i) => ({
      hostId: i % 2 === 0 ? "h1" : "h2",
      pid: i + 1,
      generation: 1,
      score: -0.15,
    }));
    expect(
      calibrateSiteThreshold(excessiveDrift, { defaultThreshold: -0.02034, maxDriftFromDefault: 0.05 }).status
    ).toBe("skipped");

    // Non-finite or negative maxDriftFromDefault must fail closed, never disable safety bounds.
    expect(
      calibrateSiteThreshold(excessiveDrift, { defaultThreshold: -0.02034, maxDriftFromDefault: Number.NaN }).status
    ).toBe("skipped");
    expect(
      calibrateSiteThreshold(excessiveDrift, { defaultThreshold: -0.02034, maxDriftFromDefault: -0.01 }).status
    ).toBe("skipped");
  });
});
