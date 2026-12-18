import { and, asc, eq, gte, lt, lte, sql } from "drizzle-orm";
import { z } from "zod";
import type { Executor, Tx } from "@/lib/db";
import { limitTransactionTime, takeTransactionLock } from "@/lib/db/locks";
import { mlScoreSamples, mlSiteCalibrationHolds, mlSiteThresholds } from "@/lib/db/schema";
import { positiveNumberFromEnv, type Environment } from "@/lib/env";
import type { SnapshotSigner } from "@/lib/content/snapshot-manifest";
import {
  calibrateSiteThreshold,
  DEFAULT_SITE_CALIBRATION_PARAMS,
  lookupDefaultModelThreshold,
  SITE_CALIBRATION_SCHEMA_VERSION,
  signSiteCalibrationManifest,
  type ProcessScoreSample,
  type SiteCalibrationManifest,
  type SiteCalibrationParams,
} from "@/lib/content/ml-site-calibration";

/** Default model family/version queried when an agent omits query parameters. */
export const DEFAULT_ML_MODEL_FAMILY = "correlation-gbm-linux";
export const DEFAULT_ML_MODEL_VERSION = "0.1.0";

/**
 * Advisory lock class serializing per-(tenant, model_family, model_version) ML site
 * threshold mutations across the scheduled calibration cron and admin recalibrate/reset.
 */
export const ML_SITE_THRESHOLD_LOCK_KEY = 66_500_002;

/** Transaction time limit (ms) for locked ML site threshold mutations. */
const ML_SITE_THRESHOLD_TX_TIMEOUT_MS = 30_000;

export async function takeMlSiteThresholdLock(
  tx: Tx,
  tenantId: string,
  modelFamily: string,
  modelVersion: string
): Promise<void> {
  await limitTransactionTime(tx, ML_SITE_THRESHOLD_TX_TIMEOUT_MS);
  await takeTransactionLock(
    tx,
    ML_SITE_THRESHOLD_LOCK_KEY,
    `${tenantId}:${modelFamily}:${modelVersion}`
  );
}

/** Hard cap on samples per agent POST so one request cannot exhaust memory. */
export const MAX_ML_SCORE_BATCH = 500;

const MODEL_IDENTIFIER = /^[a-zA-Z0-9._-]+$/;

export const MlScoreSampleInput = z
  .object({
    pid: z.number().int().min(1).max(2_147_483_647),
    generation: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().optional(),
    score: z.number().finite(),
  })
  .strict();

export const MlScoreBatchPayload = z
  .object({
    model_family: z.string().min(1).max(128).regex(MODEL_IDENTIFIER, "Invalid model_family"),
    model_version: z.string().min(1).max(64).regex(MODEL_IDENTIFIER, "Invalid model_version"),
    samples: z.array(MlScoreSampleInput).min(1).max(MAX_ML_SCORE_BATCH),
  })
  .strict();
export type MlScoreBatchPayload = z.infer<typeof MlScoreBatchPayload>;

export const MlThresholdQuery = z.object({
  model_family: z
    .string()
    .min(1)
    .max(128)
    .regex(MODEL_IDENTIFIER, "Invalid model_family")
    .default(DEFAULT_ML_MODEL_FAMILY),
  model_version: z
    .string()
    .min(1)
    .max(64)
    .regex(MODEL_IDENTIFIER, "Invalid model_version")
    .default(DEFAULT_ML_MODEL_VERSION),
});

/** Strict body schema for admin recalibrate/reset actions (no defaults, unknown keys rejected). */
export const MlAdminModelActionPayload = z
  .object({
    model_family: z.string().min(1).max(128).regex(MODEL_IDENTIFIER, "Invalid model_family"),
    model_version: z.string().min(1).max(64).regex(MODEL_IDENTIFIER, "Invalid model_version"),
  })
  .strict();
export type MlAdminModelActionPayload = z.infer<typeof MlAdminModelActionPayload>;

export type MlCalibrationPublishParams = SiteCalibrationParams & {
  /** Rolling window of benign samples retained and considered for calibration. */
  retentionDays: number;
  /** Maximum recent samples loaded per (tenant, model) during a cron pass. */
  maxSamples: number;
  /** When true (default for scheduled cron), skip models held by an administrator reset. */
  respectHold: boolean;
};

export const DEFAULT_ML_CALIBRATION_PUBLISH_PARAMS: MlCalibrationPublishParams = {
  ...DEFAULT_SITE_CALIBRATION_PARAMS,
  retentionDays: 14,
  maxSamples: 200_000,
  respectHold: true,
};

/**
 * Defaults overridden by `ML_CALIBRATION_*` environment variables.
 * A set variable with an invalid value throws (matching `snapshotParamsFromEnv`).
 */
export function mlCalibrationParamsFromEnv(env: Environment): MlCalibrationPublishParams {
  const d = DEFAULT_ML_CALIBRATION_PUBLISH_PARAMS;
  return {
    ...d,
    fpBudget: positiveNumberFromEnv(env, "ML_CALIBRATION_FP_BUDGET", d.fpBudget),
    benignRatePerDay: positiveNumberFromEnv(
      env,
      "ML_CALIBRATION_BENIGN_RATE_PER_DAY",
      d.benignRatePerDay
    ),
    minProcesses: positiveNumberFromEnv(env, "ML_CALIBRATION_MIN_PROCESSES", d.minProcesses, {
      integer: true,
    }),
    minHostsCovered: positiveNumberFromEnv(
      env,
      "ML_CALIBRATION_MIN_HOSTS_COVERED",
      d.minHostsCovered,
      { integer: true }
    ),
    retentionDays: positiveNumberFromEnv(env, "ML_CALIBRATION_RETENTION_DAYS", d.retentionDays, {
      integer: true,
    }),
    maxSamples: positiveNumberFromEnv(env, "ML_CALIBRATION_MAX_SAMPLES", d.maxSamples, {
      integer: true,
    }),
  };
}

export type PublishThresholdOutcome =
  | {
      status: "published";
      modelFamily: string;
      modelVersion: string;
      threshold: number;
      processCount: number;
      hostsCovered: number;
      calibratedAt: number;
    }
  | {
      status: "skipped";
      modelFamily: string;
      modelVersion: string;
      reason: string;
    };

/**
 * Persists a validated batch of benign per-process scores reported by an authenticated agent.
 * `tenantId` and `hostId` come strictly from the agent's mTLS enrollment record.
 */
export async function recordMlScoreSamples(
  db: Executor,
  tenantId: string,
  hostId: string,
  payload: MlScoreBatchPayload,
  now: Date = new Date()
): Promise<{ accepted: number }> {
  const rows = payload.samples.map((s) => ({
    tenantId,
    hostId,
    modelFamily: payload.model_family,
    modelVersion: payload.model_version,
    pid: s.pid,
    generation: s.generation ?? null,
    score: s.score,
    observedAt: now,
  }));
  await db.insert(mlScoreSamples).values(rows);
  return { accepted: rows.length };
}

/** Deletes score samples older than `retentionDays` from `now`. */
export async function pruneExpiredMlScoreSamples(
  db: Executor,
  now: Date,
  retentionDays: number = DEFAULT_ML_CALIBRATION_PUBLISH_PARAMS.retentionDays
): Promise<{ deleted: number }> {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  const removed = await db
    .delete(mlScoreSamples)
    .where(lt(mlScoreSamples.observedAt, cutoff))
    .returning({ id: mlScoreSamples.id });
  return { deleted: removed.length };
}

/** Lists distinct `(modelFamily, modelVersion)` pairs observed for a tenant within the window. */
export async function listActiveMlModels(
  db: Executor,
  tenantId: string,
  since: Date
): Promise<{ modelFamily: string; modelVersion: string }[]> {
  return db
    .selectDistinct({
      modelFamily: mlScoreSamples.modelFamily,
      modelVersion: mlScoreSamples.modelVersion,
    })
    .from(mlScoreSamples)
    .where(and(eq(mlScoreSamples.tenantId, tenantId), gte(mlScoreSamples.observedAt, since)));
}

/** Deletes the stored site threshold override for `(tenantId, modelFamily, modelVersion)`. */
export async function deleteSiteThreshold(
  db: Executor,
  tenantId: string,
  modelFamily: string,
  modelVersion: string
): Promise<{ deleted: boolean }> {
  const removed = await db
    .delete(mlSiteThresholds)
    .where(
      and(
        eq(mlSiteThresholds.tenantId, tenantId),
        eq(mlSiteThresholds.modelFamily, modelFamily),
        eq(mlSiteThresholds.modelVersion, modelVersion)
      )
    )
    .returning({ tenantId: mlSiteThresholds.tenantId });
  return { deleted: removed.length > 0 };
}

/** Places a durable admin calibration hold so the scheduled cron skips this model until resumed. */
export async function setSiteCalibrationHold(
  db: Executor,
  tenantId: string,
  modelFamily: string,
  modelVersion: string,
  heldBy: string | null = null,
  now: Date = new Date()
): Promise<void> {
  await db
    .insert(mlSiteCalibrationHolds)
    .values({ tenantId, modelFamily, modelVersion, heldAt: now, heldBy })
    .onConflictDoUpdate({
      target: [
        mlSiteCalibrationHolds.tenantId,
        mlSiteCalibrationHolds.modelFamily,
        mlSiteCalibrationHolds.modelVersion,
      ],
      set: { heldAt: now, heldBy },
    });
}

/** Lifts an admin calibration hold so calibration can proceed and the scheduled cron resumes. */
export async function clearSiteCalibrationHold(
  db: Executor,
  tenantId: string,
  modelFamily: string,
  modelVersion: string
): Promise<{ cleared: boolean }> {
  const removed = await db
    .delete(mlSiteCalibrationHolds)
    .where(
      and(
        eq(mlSiteCalibrationHolds.tenantId, tenantId),
        eq(mlSiteCalibrationHolds.modelFamily, modelFamily),
        eq(mlSiteCalibrationHolds.modelVersion, modelVersion)
      )
    )
    .returning({ tenantId: mlSiteCalibrationHolds.tenantId });
  return { cleared: removed.length > 0 };
}

/** Returns true when an administrator reset hold is active for `(tenantId, modelFamily, modelVersion)`. */
export async function isSiteCalibrationHeld(
  db: Executor,
  tenantId: string,
  modelFamily: string,
  modelVersion: string
): Promise<boolean> {
  const [row] = await db
    .select({ id: mlSiteCalibrationHolds.id })
    .from(mlSiteCalibrationHolds)
    .where(
      and(
        eq(mlSiteCalibrationHolds.tenantId, tenantId),
        eq(mlSiteCalibrationHolds.modelFamily, modelFamily),
        eq(mlSiteCalibrationHolds.modelVersion, modelVersion)
      )
    );
  return Boolean(row);
}

/** Fetches the stored raw manifest JSON for `(tenantId, modelFamily, modelVersion)`, if any. */
export async function loadStoredSiteThreshold(
  db: Executor,
  tenantId: string,
  modelFamily: string,
  modelVersion: string
): Promise<unknown | null> {
  const [row] = await db
    .select({ manifest: mlSiteThresholds.manifest })
    .from(mlSiteThresholds)
    .where(
      and(
        eq(mlSiteThresholds.tenantId, tenantId),
        eq(mlSiteThresholds.modelFamily, modelFamily),
        eq(mlSiteThresholds.modelVersion, modelVersion)
      )
    );
  return row ? row.manifest : null;
}

async function loadPreviousCalibratedAt(
  db: Executor,
  tenantId: string,
  modelFamily: string,
  modelVersion: string
): Promise<Date | null> {
  const [previous] = await db
    .select({ calibratedAt: mlSiteThresholds.calibratedAt })
    .from(mlSiteThresholds)
    .where(
      and(
        eq(mlSiteThresholds.tenantId, tenantId),
        eq(mlSiteThresholds.modelFamily, modelFamily),
        eq(mlSiteThresholds.modelVersion, modelVersion)
      )
    );
  return previous ? previous.calibratedAt : null;
}

/**
 * Loads recent samples fairly across hosts: ranks rows per `host_id` by recency, caps each
 * host at `maxPerHost`, and orders by rank ascending before applying the global `maxSamples`
 * limit so a single flooding host cannot evict clean hosts from the SQL result.
 */
async function loadRecentSamples(
  db: Executor,
  tenantId: string,
  modelFamily: string,
  modelVersion: string,
  since: Date,
  maxSamples: number,
  maxPerHost: number
): Promise<ProcessScoreSample[]> {
  const ranked = db
    .select({
      hostId: mlScoreSamples.hostId,
      pid: mlScoreSamples.pid,
      generation: mlScoreSamples.generation,
      score: mlScoreSamples.score,
      rn: sql<number>`row_number() over (partition by ${mlScoreSamples.hostId} order by ${mlScoreSamples.observedAt} desc)`.as(
        "rn"
      ),
    })
    .from(mlScoreSamples)
    .where(
      and(
        eq(mlScoreSamples.tenantId, tenantId),
        eq(mlScoreSamples.modelFamily, modelFamily),
        eq(mlScoreSamples.modelVersion, modelVersion),
        gte(mlScoreSamples.observedAt, since)
      )
    )
    .as("ranked");

  return db
    .select({
      hostId: ranked.hostId,
      pid: ranked.pid,
      generation: ranked.generation,
      score: ranked.score,
    })
    .from(ranked)
    .where(lte(ranked.rn, maxPerHost))
    .orderBy(asc(ranked.rn))
    .limit(maxSamples);
}

async function upsertSiteThreshold(
  db: Executor,
  tenantId: string,
  modelFamily: string,
  modelVersion: string,
  manifest: SiteCalibrationManifest
): Promise<void> {
  const data = {
    threshold: manifest.threshold,
    processCount: manifest.process_count,
    hostsCovered: manifest.hosts_covered,
    calibratedAt: new Date(manifest.calibrated_at * 1000),
    manifest,
  };
  await db
    .insert(mlSiteThresholds)
    .values({ tenantId, modelFamily, modelVersion, ...data })
    .onConflictDoUpdate({
      target: [mlSiteThresholds.tenantId, mlSiteThresholds.modelFamily, mlSiteThresholds.modelVersion],
      set: data,
    });
}

function skippedOutcome(modelFamily: string, modelVersion: string, reason: string): PublishThresholdOutcome {
  return { status: "skipped", modelFamily, modelVersion, reason };
}

async function checkPublishGuards(
  db: Executor,
  tenantId: string,
  modelFamily: string,
  modelVersion: string,
  calibratedAtSec: number,
  respectHold: boolean
): Promise<string | null> {
  if (respectHold && (await isSiteCalibrationHeld(db, tenantId, modelFamily, modelVersion))) {
    return "calibration is held by an administrator reset (use Recalibrate now to resume)";
  }
  const previousAt = await loadPreviousCalibratedAt(db, tenantId, modelFamily, modelVersion);
  if (previousAt && calibratedAtSec <= Math.floor(previousAt.getTime() / 1000)) {
    const previousSec = Math.floor(previousAt.getTime() / 1000);
    return `calibrated_at ${calibratedAtSec} is not later than the threshold in force (${previousSec})`;
  }
  return null;
}

/**
 * Calibrates, signs, and stores one tenant's per-site ML threshold for a given model.
 * Never throws for expected refusals (insufficient hosts/processes, out-of-bounds threshold,
 * admin reset hold, or non-monotonic timestamp): returns `{ status: "skipped", reason }` and
 * leaves any previously published threshold in force.
 */
export async function publishSiteThreshold(
  db: Executor,
  tenantId: string,
  modelFamily: string,
  modelVersion: string,
  signer: SnapshotSigner,
  now: Date,
  overrides: Partial<MlCalibrationPublishParams> = {}
): Promise<PublishThresholdOutcome> {
  const params: MlCalibrationPublishParams = {
    ...DEFAULT_ML_CALIBRATION_PUBLISH_PARAMS,
    ...overrides,
    respectHold: overrides.respectHold ?? DEFAULT_ML_CALIBRATION_PUBLISH_PARAMS.respectHold,
  };
  const defaultThreshold = overrides.defaultThreshold ?? lookupDefaultModelThreshold(modelFamily, modelVersion);
  if (defaultThreshold === null) {
    return skippedOutcome(modelFamily, modelVersion, `no shipped default threshold registered for ${modelFamily}:${modelVersion}`);
  }

  const calibratedAtSec = Math.floor(now.getTime() / 1000);
  const guardFailure = await checkPublishGuards(
    db, tenantId, modelFamily, modelVersion, calibratedAtSec, params.respectHold
  );
  if (guardFailure) return skippedOutcome(modelFamily, modelVersion, guardFailure);

  const since = new Date(now.getTime() - params.retentionDays * 86_400_000);
  const samples = await loadRecentSamples(
    db, tenantId, modelFamily, modelVersion, since, params.maxSamples, params.maxProcessesPerHost
  );
  const outcome = calibrateSiteThreshold(samples, { ...params, defaultThreshold }, calibratedAtSec);
  if (outcome.status === "skipped") return skippedOutcome(modelFamily, modelVersion, outcome.reason);

  const manifest = await signSiteCalibrationManifest(
    {
      schema_version: SITE_CALIBRATION_SCHEMA_VERSION,
      kind: "ml-site-threshold",
      tenant_id: tenantId,
      model_family: modelFamily,
      model_version: modelVersion,
      threshold: outcome.threshold,
      fp_budget_per_endpoint_day: params.fpBudget,
      benign_baseline_rate: params.benignRatePerDay,
      process_count: outcome.processCount,
      hosts_covered: outcome.hostsCovered,
      calibrated_at: outcome.calibratedAt,
    },
    signer
  );
  await upsertSiteThreshold(db, tenantId, modelFamily, modelVersion, manifest);

  return {
    status: "published",
    modelFamily,
    modelVersion,
    threshold: outcome.threshold,
    processCount: outcome.processCount,
    hostsCovered: outcome.hostsCovered,
    calibratedAt: outcome.calibratedAt,
  };
}
