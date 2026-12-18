import { and, asc, eq, gte, sql } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { mlScoreSamples, mlSiteCalibrationHolds, mlSiteThresholds } from "@/lib/db/schema";
import { DEFAULT_ML_CALIBRATION_PUBLISH_PARAMS } from "@/lib/content/ml-site-threshold-publish";

import {
  DEFAULT_MODEL_THRESHOLDS,
  lookupDefaultModelThreshold,
} from "@/lib/content/ml-site-calibration";
export { DEFAULT_MODEL_THRESHOLDS, lookupDefaultModelThreshold };

/** Agent-side SiteCalibrationManifest TTL (days) before agents reject and fall back to default. */
export const ML_THRESHOLD_TTL_DAYS = 14;

/** Lead window (hours) before expiry during which a threshold is flagged `expiring`. */
export const ML_THRESHOLD_EXPIRING_LEAD_HOURS = 48;

/** Default absolute threshold shift from the shipped default that flags `drifted`. */
export const DEFAULT_ML_DRIFT_DELTA = 0.025;

export type MlCalibrationHealth = "healthy" | "drifted" | "expiring" | "expired" | "pending" | "held";

export type MlModelCalibrationStatus = {
  modelFamily: string;
  modelVersion: string;
  status: MlCalibrationHealth;
  activeThreshold: number | null;
  defaultThreshold: number | null;
  deltaFromDefault: number | null;
  processCount: number;
  hostsCovered: number;
  recentSampleCount: number;
  recentHostCount: number;
  calibratedAt: string | null;
  expiresAt: string | null;
  ageHours: number | null;
  heldAt: string | null;
  alerts: string[];
};

export type MlCalibrationSummary = {
  total: number;
  healthy: number;
  drifted: number;
  expiring: number;
  expired: number;
  pending: number;
  held: number;
};

export type MlCalibrationObservability = {
  evaluatedAt: string;
  retentionDays: number;
  ttlDays: number;
  driftAlertDelta: number;
  summary: MlCalibrationSummary;
  models: MlModelCalibrationStatus[];
};

export type MlObservabilityOptions = {
  retentionDays?: number;
  ttlDays?: number;
  expiringLeadHours?: number;
  driftAlertDelta?: number;
};



export type RawThresholdSnapshot = {
  modelFamily: string;
  modelVersion: string;
  threshold: number;
  processCount: number;
  hostsCovered: number;
  calibratedAt: Date;
};

export type RawSampleCoverage = {
  modelFamily: string;
  modelVersion: string;
  sampleCount: number;
  hostCount: number;
};

export type RawCalibrationHold = {
  modelFamily: string;
  modelVersion: string;
  heldAt: Date;
};

function buildHeldStatus(
  modelFamily: string,
  modelVersion: string,
  defaultThreshold: number | null,
  coverage: RawSampleCoverage | null,
  hold: RawCalibrationHold
): MlModelCalibrationStatus {
  const recentSampleCount = coverage?.sampleCount ?? 0;
  const recentHostCount = coverage?.hostCount ?? 0;
  return {
    modelFamily,
    modelVersion,
    status: "held",
    activeThreshold: null,
    defaultThreshold,
    deltaFromDefault: null,
    processCount: 0,
    hostsCovered: 0,
    recentSampleCount,
    recentHostCount,
    calibratedAt: null,
    expiresAt: null,
    ageHours: null,
    heldAt: hold.heldAt.toISOString(),
    alerts: [
      "Scheduled recalibration is held after an administrator reset; agents use the shipped default until Recalibrate now is run.",
    ],
  };
}

function buildPendingStatus(
  modelFamily: string,
  modelVersion: string,
  defaultThreshold: number | null,
  coverage: RawSampleCoverage | null
): MlModelCalibrationStatus {
  const recentSampleCount = coverage?.sampleCount ?? 0;
  const recentHostCount = coverage?.hostCount ?? 0;
  const hostWord = recentHostCount === 1 ? "host" : "hosts";
  return {
    modelFamily,
    modelVersion,
    status: "pending",
    activeThreshold: null,
    defaultThreshold,
    deltaFromDefault: null,
    processCount: 0,
    hostsCovered: 0,
    recentSampleCount,
    recentHostCount,
    calibratedAt: null,
    expiresAt: null,
    ageHours: null,
    heldAt: null,
    alerts: [`Awaiting initial calibration (${recentSampleCount} recent samples across ${recentHostCount} ${hostWord}).`],
  };
}

function formatDriftAlert(
  deltaFromDefault: number | null,
  defaultThreshold: number | null,
  driftAlertDelta: number
): string | null {
  if (deltaFromDefault === null || Math.abs(deltaFromDefault) < driftAlertDelta) return null;
  const sign = deltaFromDefault >= 0 ? "+" : "";
  const def = defaultThreshold !== null ? defaultThreshold.toFixed(4) : "n/a";
  return `Threshold drifted ${sign}${deltaFromDefault.toFixed(4)} from shipped default (${def}).`;
}

function classifyPublishedHealth(
  remainingHours: number,
  expiringLeadHours: number,
  deltaFromDefault: number | null,
  defaultThreshold: number | null,
  driftAlertDelta: number
): { status: MlCalibrationHealth; alerts: string[] } {
  const alerts: string[] = [];
  const isExpired = remainingHours <= 0;
  const isExpiring = !isExpired && remainingHours <= expiringLeadHours;
  const driftMsg = formatDriftAlert(deltaFromDefault, defaultThreshold, driftAlertDelta);

  if (isExpired) {
    alerts.push(
      `Calibration expired ${Math.round(Math.abs(remainingHours))}h ago — newly started or re-syncing agents reject expired manifests until the next calibration.`
    );
  } else if (isExpiring) {
    alerts.push(`Calibration expires in ${Math.max(1, Math.round(remainingHours))}h.`);
  }
  if (driftMsg) alerts.push(driftMsg);

  const status: MlCalibrationHealth = isExpired
    ? "expired"
    : isExpiring
      ? "expiring"
      : driftMsg
        ? "drifted"
        : "healthy";
  return { status, alerts };
}

/**
 * Pure classification of a single `(modelFamily, modelVersion)` calibration state for a tenant:
 * compares the active recalibrated threshold against its shipped default, checks TTL expiry,
 * and surfaces human-readable drift/expiry alerts.
 */
export function evaluateMlCalibrationStatus(
  modelFamily: string,
  modelVersion: string,
  published: RawThresholdSnapshot | null,
  coverage: RawSampleCoverage | null,
  now: Date,
  opts: MlObservabilityOptions = {},
  hold: RawCalibrationHold | null = null
): MlModelCalibrationStatus {
  const defaultThreshold = lookupDefaultModelThreshold(modelFamily, modelVersion);
  if (!published) {
    if (hold) {
      return buildHeldStatus(modelFamily, modelVersion, defaultThreshold, coverage, hold);
    }
    return buildPendingStatus(modelFamily, modelVersion, defaultThreshold, coverage);
  }

  const ttlDays = opts.ttlDays ?? ML_THRESHOLD_TTL_DAYS;
  const expiringLeadHours = opts.expiringLeadHours ?? ML_THRESHOLD_EXPIRING_LEAD_HOURS;
  const driftAlertDelta = opts.driftAlertDelta ?? DEFAULT_ML_DRIFT_DELTA;

  const deltaFromDefault = defaultThreshold !== null ? published.threshold - defaultThreshold : null;
  const calibratedMs = published.calibratedAt.getTime();
  const expiresMs = calibratedMs + ttlDays * 86_400_000;
  const ageHours = Math.max(0, (now.getTime() - calibratedMs) / 3_600_000);
  const remainingHours = (expiresMs - now.getTime()) / 3_600_000;
  const { status, alerts } = classifyPublishedHealth(
    remainingHours,
    expiringLeadHours,
    deltaFromDefault,
    defaultThreshold,
    driftAlertDelta
  );

  return {
    modelFamily,
    modelVersion,
    status,
    activeThreshold: published.threshold,
    defaultThreshold,
    deltaFromDefault,
    processCount: published.processCount,
    hostsCovered: published.hostsCovered,
    recentSampleCount: coverage?.sampleCount ?? 0,
    recentHostCount: coverage?.hostCount ?? 0,
    calibratedAt: published.calibratedAt.toISOString(),
    expiresAt: new Date(expiresMs).toISOString(),
    ageHours: Math.round(ageHours * 10) / 10,
    heldAt: hold ? hold.heldAt.toISOString() : null,
    alerts,
  };
}

type MergedEntry = {
  modelFamily: string;
  modelVersion: string;
  published: RawThresholdSnapshot | null;
  coverage: RawSampleCoverage | null;
  hold: RawCalibrationHold | null;
};

function getOrInitEntry(
  byKey: Map<string, MergedEntry>,
  modelFamily: string,
  modelVersion: string
): MergedEntry {
  const key = `${modelFamily}\0${modelVersion}`;
  let entry = byKey.get(key);
  if (!entry) {
    entry = { modelFamily, modelVersion, published: null, coverage: null, hold: null };
    byKey.set(key, entry);
  }
  return entry;
}

function mergeThresholdsAndCoverage(
  thresholdRows: RawThresholdSnapshot[],
  sampleRows: RawSampleCoverage[],
  holdRows: RawCalibrationHold[] = []
) {
  const byKey = new Map<string, MergedEntry>();
  for (const row of thresholdRows) {
    getOrInitEntry(byKey, row.modelFamily, row.modelVersion).published = row;
  }
  for (const row of sampleRows) {
    getOrInitEntry(byKey, row.modelFamily, row.modelVersion).coverage = {
      modelFamily: row.modelFamily,
      modelVersion: row.modelVersion,
      sampleCount: Number(row.sampleCount),
      hostCount: Number(row.hostCount),
    };
  }
  for (const row of holdRows) {
    getOrInitEntry(byKey, row.modelFamily, row.modelVersion).hold = row;
  }
  return Array.from(byKey.values()).sort((a, b) =>
    a.modelFamily !== b.modelFamily
      ? a.modelFamily.localeCompare(b.modelFamily)
      : a.modelVersion.localeCompare(b.modelVersion)
  );
}

function summarizeCalibration(models: MlModelCalibrationStatus[]): MlCalibrationSummary {
  const summary: MlCalibrationSummary = {
    total: models.length,
    healthy: 0,
    drifted: 0,
    expiring: 0,
    expired: 0,
    pending: 0,
    held: 0,
  };
  for (const m of models) summary[m.status] += 1;
  return summary;
}

function queryCalibrationHolds(db: Executor, tenantId: string): Promise<RawCalibrationHold[]> {
  return db
    .select({
      modelFamily: mlSiteCalibrationHolds.modelFamily,
      modelVersion: mlSiteCalibrationHolds.modelVersion,
      heldAt: mlSiteCalibrationHolds.heldAt,
    })
    .from(mlSiteCalibrationHolds)
    .where(eq(mlSiteCalibrationHolds.tenantId, tenantId))
    .orderBy(asc(mlSiteCalibrationHolds.modelFamily), asc(mlSiteCalibrationHolds.modelVersion));
}

/**
 * Loads per-model ML site calibration & drift observability for one tenant.
 * Strictly scoped to `tenantId`.
 */
export async function loadMlCalibrationObservability(
  db: Executor,
  tenantId: string,
  now: Date = new Date(),
  opts: MlObservabilityOptions = {}
): Promise<MlCalibrationObservability> {
  const retentionDays = opts.retentionDays ?? DEFAULT_ML_CALIBRATION_PUBLISH_PARAMS.retentionDays;
  const ttlDays = opts.ttlDays ?? ML_THRESHOLD_TTL_DAYS;
  const driftAlertDelta = opts.driftAlertDelta ?? DEFAULT_ML_DRIFT_DELTA;
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);

  const [thresholdRows, sampleRows, holdRows] = await Promise.all([
    db
      .select({
        modelFamily: mlSiteThresholds.modelFamily,
        modelVersion: mlSiteThresholds.modelVersion,
        threshold: mlSiteThresholds.threshold,
        processCount: mlSiteThresholds.processCount,
        hostsCovered: mlSiteThresholds.hostsCovered,
        calibratedAt: mlSiteThresholds.calibratedAt,
      })
      .from(mlSiteThresholds)
      .where(eq(mlSiteThresholds.tenantId, tenantId))
      .orderBy(asc(mlSiteThresholds.modelFamily), asc(mlSiteThresholds.modelVersion)),
    db
      .select({
        modelFamily: mlScoreSamples.modelFamily,
        modelVersion: mlScoreSamples.modelVersion,
        sampleCount: sql<number>`count(*)::int`,
        hostCount: sql<number>`count(distinct ${mlScoreSamples.hostId})::int`,
      })
      .from(mlScoreSamples)
      .where(and(eq(mlScoreSamples.tenantId, tenantId), gte(mlScoreSamples.observedAt, cutoff)))
      .groupBy(mlScoreSamples.modelFamily, mlScoreSamples.modelVersion)
      .orderBy(asc(mlScoreSamples.modelFamily), asc(mlScoreSamples.modelVersion)),
    queryCalibrationHolds(db, tenantId),
  ]);

  const models = mergeThresholdsAndCoverage(thresholdRows, sampleRows, holdRows).map((entry) =>
    evaluateMlCalibrationStatus(
      entry.modelFamily,
      entry.modelVersion,
      entry.published,
      entry.coverage,
      now,
      opts,
      entry.hold
    )
  );

  return {
    evaluatedAt: now.toISOString(),
    retentionDays,
    ttlDays,
    driftAlertDelta,
    summary: summarizeCalibration(models),
    models,
  };
}
