import { NextRequest, NextResponse } from "next/server";
import { verifyCronRequest } from "@/lib/access/cron-auth";
import { db } from "@/lib/db";
import { tenants } from "@/lib/db/schema";
import { loadSnapshotSigner, type SnapshotSigner } from "@/lib/content/snapshot-manifest";
import {
  listActiveMlModels,
  mlCalibrationParamsFromEnv,
  pruneExpiredMlScoreSamples,
  publishSiteThreshold,
  takeMlSiteThresholdLock,
  type MlCalibrationPublishParams,
} from "@/lib/content/ml-site-threshold-publish";

type TenantCalibrationResult = {
  tenantId: string;
  modelFamily?: string;
  modelVersion?: string;
  status: string;
  threshold?: number;
  reason?: string;
};

async function calibrateTenant(
  tenantId: string,
  signer: SnapshotSigner,
  now: Date,
  since: Date,
  params: MlCalibrationPublishParams
): Promise<TenantCalibrationResult[]> {
  try {
    const models = await listActiveMlModels(db, tenantId, since);
    const out: TenantCalibrationResult[] = [];
    for (const { modelFamily, modelVersion } of models) {
      try {
        const outcome = await db.transaction(async (tx) => {
          await takeMlSiteThresholdLock(tx, tenantId, modelFamily, modelVersion);
          return publishSiteThreshold(tx, tenantId, modelFamily, modelVersion, signer, now, params);
        });
        out.push(
          outcome.status === "published"
            ? { tenantId, modelFamily, modelVersion, status: "published", threshold: outcome.threshold }
            : { tenantId, modelFamily, modelVersion, status: "skipped", reason: outcome.reason }
        );
      } catch (error) {
        console.error(`ML threshold calibration failed for tenant ${tenantId} (${modelFamily}@${modelVersion}):`, error);
        out.push({ tenantId, modelFamily, modelVersion, status: "failed" });
      }
    }
    return out;
  } catch (error) {
    console.error(`ML model discovery failed for tenant ${tenantId}:`, error);
    return [{ tenantId, status: "failed" }];
  }
}

/**
 * GET /api/cron/calibrate-ml-thresholds
 * Scheduled job: prunes expired benign ML score samples, then recalibrates, signs,
 * and stores each tenant's per-site ML threshold manifest for every active model.
 * Without a configured signer (`SYNTHAEA_SNAPSHOT_SIGNER`), answers 503 and changes
 * nothing. One tenant's failure does not stop the others.
 *
 * Authentication: CRON_SECRET bearer (`verifyCronRequest`).
 */
export async function GET(req: NextRequest) {
  try {
    const denied = await verifyCronRequest(req);
    if (denied) return denied;

    const signer = loadSnapshotSigner();
    if (!signer) {
      return NextResponse.json({ error: "Snapshot signing is not configured" }, { status: 503 });
    }
    const params = mlCalibrationParamsFromEnv(process.env);
    const now = new Date();
    const since = new Date(now.getTime() - params.retentionDays * 86_400_000);

    const { deleted: pruned } = await pruneExpiredMlScoreSamples(db, now, params.retentionDays);
    const tenantIds = await db.select({ id: tenants.id }).from(tenants);
    const results: TenantCalibrationResult[] = [];
    for (const { id } of tenantIds) {
      results.push(...(await calibrateTenant(id, signer, now, since, params)));
    }

    return NextResponse.json({ tenants: tenantIds.length, pruned, results });
  } catch (error) {
    console.error("ML threshold calibration cron error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
