import { createPublicKey, verify as edVerify } from "node:crypto";
import { z } from "zod";
import { sortKeysDeep } from "@/lib/content/manifest";
import type { SnapshotSigner } from "@/lib/content/snapshot-manifest";

/**
 * Per-site ML threshold recalibration and signed threshold manifest.
 *
 * Mirrors the exact per-process minimum + conservative finite-sample conformal
 * calibration implemented in `synthaea-lab/ml` (`synthaea_ml/training/gbm_correlation.py`)
 * so the control plane can recalibrate a tenant's `threshold` from benign site scores
 * without changing or re-distributing the `model.onnx` graph.
 */
export const SITE_CALIBRATION_LEGACY_SCHEMA_VERSION = 1;
export const SITE_CALIBRATION_SCHEMA_VERSION = 2;

/**
 * Shipped default thresholds for registered correlation models.
 * Used as the baseline reference when bounding calibration drift and reporting observability.
 */
export const DEFAULT_MODEL_THRESHOLDS: Readonly<Record<string, number>> = {
  "correlation-gbm-linux:0.1.0": -0.036506,
  "correlation-gbm-linux:0.2.0": -0.02034,
  "correlation-gbm-linux:0.3.0": -0.04905,
  "correlation-gbm-linux:0.4.0": -0.041932,
  "correlation-iforest-linux:0.1.0": -0.016991,
};

export function lookupDefaultModelThreshold(
  modelFamily: string,
  modelVersion: string
): number | null {
  const key = `${modelFamily}:${modelVersion}`;
  return Object.prototype.hasOwnProperty.call(DEFAULT_MODEL_THRESHOLDS, key)
    ? DEFAULT_MODEL_THRESHOLDS[key]
    : null;
}

/** SPKI prefix for a raw 32-byte Ed25519 public key. */
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

const SiteCalibrationManifestBase = {
  kind: z.literal("ml-site-threshold"),
  model_family: z.string().min(1),
  model_version: z.string().min(1),
  /** Decision-style threshold: scores strictly below this value are anomalous. */
  threshold: z.number().finite(),
  fp_budget_per_endpoint_day: z.number().positive(),
  benign_baseline_rate: z.number().positive(),
  process_count: z.number().int().min(1),
  hosts_covered: z.number().int().min(1),
  /** Unix seconds when calibration was computed. */
  calibrated_at: z.number().int().min(0),
  signature: z.string(),
};

export const SiteCalibrationManifestV1 = z
  .object({
    schema_version: z.literal(SITE_CALIBRATION_LEGACY_SCHEMA_VERSION),
    ...SiteCalibrationManifestBase,
  })
  .strict();

export const SiteCalibrationManifestV2 = z
  .object({
    schema_version: z.literal(SITE_CALIBRATION_SCHEMA_VERSION),
    ...SiteCalibrationManifestBase,
    /** Tenant this threshold was calibrated for (binds signature against cross-tenant replay). */
    tenant_id: z.string().min(1),
  })
  .strict();

export const SiteCalibrationManifest = z.discriminatedUnion("schema_version", [
  SiteCalibrationManifestV1,
  SiteCalibrationManifestV2,
]);
export type SiteCalibrationManifestV1 = z.infer<typeof SiteCalibrationManifestV1>;
export type SiteCalibrationManifestV2 = z.infer<typeof SiteCalibrationManifestV2>;
export type SiteCalibrationManifest = z.infer<typeof SiteCalibrationManifest>;

export type ProcessScoreSample = {
  hostId: string;
  pid: number;
  generation?: number | null;
  score: number;
};

export type SiteCalibrationParams = {
  /** Target false positives per endpoint per day (default 5.0 over 1000 = 0.5%). */
  fpBudget: number;
  /** Estimated benign scored processes per endpoint per day (default 1000.0). */
  benignRatePerDay: number;
  /** Apply finite-sample conservative margin (default true). */
  conservative: boolean;
  /** Minimum distinct benign process incarnations required to publish (fail-closed guard). */
  minProcesses: number;
  /** Minimum distinct reporting hosts required to publish (fail-closed guard). */
  minHostsCovered: number;
  /** Minimum distinct benign process incarnations required per qualifying host. */
  minProcessesPerHost: number;
  /** Cap on distinct process incarnations contributed by any single host (anti-flood). */
  maxProcessesPerHost: number;
  /** Hard safety bounds for the computed threshold so poisoned batches cannot break detection. */
  minThreshold: number;
  maxThreshold: number;
  /** Optional shipped default threshold for the model; when set, bounds max drift. */
  defaultThreshold?: number | null;
  /** Maximum allowed absolute drift from `defaultThreshold` before failing closed (default 0.05). */
  maxDriftFromDefault: number;
};

export const DEFAULT_SITE_CALIBRATION_PARAMS: SiteCalibrationParams = {
  fpBudget: 5.0,
  benignRatePerDay: 1000.0,
  conservative: true,
  minProcesses: 500,
  minHostsCovered: 2,
  minProcessesPerHost: 50,
  maxProcessesPerHost: 20_000,
  minThreshold: -0.5,
  maxThreshold: 0.25,
  defaultThreshold: null,
  maxDriftFromDefault: 0.05,
};

export type SiteCalibrationOutcome =
  | {
      status: "calibrated";
      threshold: number;
      effectiveFpBudget: number;
      processCount: number;
      hostsCovered: number;
      calibratedAt: number;
    }
  | { status: "skipped"; reason: string };

/**
 * Reduces per-snapshot scores to one score per process incarnation: the lowest (most
 * anomalous) score, matching the agent's runtime `ML_BEHAVIOR` / belief semantics.
 * Non-finite scores (`NaN`, `±Infinity`) are dropped.
 */
export function aggregateProcessMinScores(samples: readonly ProcessScoreSample[]): number[] {
  const minByProc = new Map<string, number>();
  for (const sample of samples) {
    if (!Number.isFinite(sample.score)) continue;
    const key = `${sample.hostId}:${sample.pid}:${sample.generation ?? "none"}`;
    const prev = minByProc.get(key);
    if (prev === undefined || sample.score < prev) {
      minByProc.set(key, sample.score);
    }
  }
  return Array.from(minByProc.values());
}

/**
 * Exact TypeScript counterpart of `gbm_correlation.conservative_fp_budget`: lowers
 * `fpBudget` by a finite-sample safety margin so block-correlated site captures do not
 * overshoot their target FPR out of sample.
 */
export function conservativeFpBudget(
  fpBudget: number,
  benignRatePerDay: number,
  nSamples: number,
  z = 1.96
): number {
  if (nSamples <= 0 || benignRatePerDay <= 0) return fpBudget;
  const alpha = Math.min(Math.max(fpBudget / benignRatePerDay, 1e-6), 0.5);
  const nEff = Math.max(50.0, nSamples / 8.0);
  const margin = z * Math.sqrt((alpha * (1.0 - alpha)) / nEff);
  const alphaSafe = Math.max(alpha * 0.25, alpha - margin);
  return alphaSafe * benignRatePerDay;
}

/**
 * Linear-interpolation percentile matching `numpy.percentile(values, percentile, method="linear")`.
 */
export function linearPercentile(values: readonly number[], percentile: number): number {
  if (values.length === 0) {
    throw new Error("cannot compute percentile of empty array");
  }
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const clamped = Math.min(Math.max(percentile, 0), 100);
  const rank = (clamped / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  const frac = rank - lo;
  return sorted[lo] + frac * (sorted[hi] - sorted[lo]);
}

/**
 * Reduces per-snapshot scores to per-process minimum scores grouped by `hostId`,
 * capping each host at `maxProcessesPerHost` distinct process incarnations so a single
 * flooding host cannot dominate the tenant calibration pool.
 */
export function aggregateProcessMinScoresByHost(
  samples: readonly ProcessScoreSample[],
  maxProcessesPerHost: number = DEFAULT_SITE_CALIBRATION_PARAMS.maxProcessesPerHost
): Map<string, number[]> {
  const byHost = new Map<string, Map<string, number>>();
  for (const sample of samples) {
    if (!Number.isFinite(sample.score)) continue;
    let hostProcs = byHost.get(sample.hostId);
    if (!hostProcs) {
      hostProcs = new Map<string, number>();
      byHost.set(sample.hostId, hostProcs);
    }
    const procKey = `${sample.pid}:${sample.generation ?? "none"}`;
    const prev = hostProcs.get(procKey);
    if (prev === undefined) {
      if (hostProcs.size >= maxProcessesPerHost) continue;
      hostProcs.set(procKey, sample.score);
    } else if (sample.score < prev) {
      hostProcs.set(procKey, sample.score);
    }
  }
  const out = new Map<string, number[]>();
  byHost.forEach((procs, hostId) => {
    out.set(hostId, Array.from(procs.values()));
  });
  return out;
}

function computeHostThreshold(scores: readonly number[], cfg: SiteCalibrationParams): number {
  const eff = cfg.conservative
    ? conservativeFpBudget(cfg.fpBudget, cfg.benignRatePerDay, scores.length)
    : cfg.fpBudget;
  return linearPercentile(scores, (eff / cfg.benignRatePerDay) * 100.0);
}

function effectiveSafetyBounds(cfg: SiteCalibrationParams): [number, number] | null {
  if (
    !Number.isFinite(cfg.maxDriftFromDefault) ||
    cfg.maxDriftFromDefault < 0 ||
    !Number.isFinite(cfg.minThreshold) ||
    !Number.isFinite(cfg.maxThreshold) ||
    cfg.minThreshold > cfg.maxThreshold
  ) {
    return null;
  }
  let lo = cfg.minThreshold;
  let hi = cfg.maxThreshold;
  if (cfg.defaultThreshold !== null && cfg.defaultThreshold !== undefined) {
    if (!Number.isFinite(cfg.defaultThreshold)) return null;
    lo = Math.max(lo, cfg.defaultThreshold - cfg.maxDriftFromDefault);
    hi = Math.min(hi, cfg.defaultThreshold + cfg.maxDriftFromDefault);
  }
  return lo <= hi ? [lo, hi] : null;
}

function selectSiteThreshold(
  qualifying: readonly number[][],
  pooled: readonly number[],
  effectiveFpBudget: number,
  cfg: SiteCalibrationParams
): number {
  if (qualifying.length >= 3) {
    return linearPercentile(
      qualifying.map((hostScores) => computeHostThreshold(hostScores, cfg)),
      50.0
    );
  }
  if (
    qualifying.length === 2 &&
    cfg.defaultThreshold !== null &&
    cfg.defaultThreshold !== undefined &&
    Number.isFinite(cfg.defaultThreshold)
  ) {
    const t0 = computeHostThreshold(qualifying[0], cfg);
    const t1 = computeHostThreshold(qualifying[1], cfg);
    return linearPercentile([t0, t1, cfg.defaultThreshold], 50.0);
  }
  return linearPercentile(pooled, (effectiveFpBudget / cfg.benignRatePerDay) * 100.0);
}

/**
 * Computes a site's conformal ML threshold from benign process-score samples, enforcing:
 * - minimum distinct processes per qualifying host (`minProcessesPerHost`) and `minHostsCovered`;
 * - per-host process cap (`maxProcessesPerHost`) to resist single-host sample flooding;
 * - median of per-host conformal thresholds when `>= 3` hosts qualify (Byzantine resistance
 *   against a compromised host); median of `[host0, host1, defaultThreshold]` when 2 hosts
 *   qualify and `defaultThreshold` is known (so 1 host cannot pull across the default);
 *   pooled conformal percentile otherwise;
 * - hard safety bounds tightened by `±maxDriftFromDefault` when `defaultThreshold` is known.
 */
export function calibrateSiteThreshold(
  samples: readonly ProcessScoreSample[],
  params: Partial<SiteCalibrationParams> = {},
  nowSec: number = Math.floor(Date.now() / 1000)
): SiteCalibrationOutcome {
  const cfg: SiteCalibrationParams = { ...DEFAULT_SITE_CALIBRATION_PARAMS, ...params };
  const byHost = aggregateProcessMinScoresByHost(samples, cfg.maxProcessesPerHost);
  const qualifying = Array.from(byHost.values()).filter((s) => s.length >= cfg.minProcessesPerHost);

  if (qualifying.length < cfg.minHostsCovered) {
    return {
      status: "skipped",
      reason: `insufficient host coverage (${qualifying.length} < ${cfg.minHostsCovered} hosts with >= ${cfg.minProcessesPerHost} processes)`,
    };
  }

  const pooled = qualifying.flat();
  if (pooled.length < cfg.minProcesses) {
    return {
      status: "skipped",
      reason: `insufficient benign processes (${pooled.length} < ${cfg.minProcesses})`,
    };
  }

  const effectiveFpBudget = cfg.conservative
    ? conservativeFpBudget(cfg.fpBudget, cfg.benignRatePerDay, pooled.length)
    : cfg.fpBudget;

  const threshold = selectSiteThreshold(qualifying, pooled, effectiveFpBudget, cfg);

  const bounds = effectiveSafetyBounds(cfg);
  if (!bounds) {
    return { status: "skipped", reason: "invalid calibration safety bounds configuration" };
  }
  const [lo, hi] = bounds;
  if (!Number.isFinite(threshold) || threshold < lo || threshold > hi) {
    return {
      status: "skipped",
      reason: `computed threshold ${threshold} outside safety bounds [${lo}, ${hi}]`,
    };
  }

  return {
    status: "calibrated",
    threshold,
    effectiveFpBudget,
    processCount: pooled.length,
    hostsCovered: qualifying.length,
    calibratedAt: nowSec,
  };
}

export function canonicalSiteCalibrationManifest(
  manifest:
    | SiteCalibrationManifest
    | Omit<SiteCalibrationManifestV1, "signature">
    | Omit<SiteCalibrationManifestV2, "signature">
): string {
  return JSON.stringify(sortKeysDeep({ ...manifest, signature: "" }), null, 2);
}

/** Signs a per-site threshold manifest (schema v2, tenant-bound) using the Ed25519 snapshot signer. */
export async function signSiteCalibrationManifest(
  manifest: Omit<SiteCalibrationManifestV2, "signature">,
  signer: SnapshotSigner
): Promise<SiteCalibrationManifestV2> {
  const unsigned = { ...manifest, signature: "" };
  const sig = await signer.sign(Buffer.from(canonicalSiteCalibrationManifest(unsigned), "utf8"));
  return SiteCalibrationManifestV2.parse({
    ...unsigned,
    signature: Buffer.from(sig).toString("base64"),
  });
}

/** Verifies a signed per-site threshold manifest against a raw 32-byte Ed25519 public key. */
export function verifySiteCalibrationManifest(
  manifest: SiteCalibrationManifest,
  publicKeyRaw: Uint8Array
): boolean {
  const parsed = SiteCalibrationManifest.safeParse(manifest);
  if (!parsed.success || !parsed.data.signature) return false;
  const pubKey = createPublicKey({
    key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(publicKeyRaw)]),
    format: "der",
    type: "spki",
  });
  const canonical = Buffer.from(canonicalSiteCalibrationManifest(parsed.data), "utf8");
  const sigBytes = Buffer.from(parsed.data.signature, "base64");
  if (sigBytes.length !== 64) return false;
  return edVerify(null, canonical, pubKey, sigBytes);
}
