import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireTenantAdmin } from "@/lib/access/admin-auth";
import { recordAudit } from "@/lib/audit";
import { invalidRequest, route } from "@/lib/http/handler";
import { readJsonBody } from "@/lib/http/json-body";
import { loadSnapshotSigner } from "@/lib/content/snapshot-manifest";
import {
  MlAdminModelActionPayload,
  clearSiteCalibrationHold,
  mlCalibrationParamsFromEnv,
  publishSiteThreshold,
  takeMlSiteThresholdLock,
} from "@/lib/content/ml-site-threshold-publish";

/**
 * POST /api/ml/observability/recalibrate
 * Admin endpoint: lift any admin reset hold and trigger an on-demand per-site ML
 * threshold calibration for one `(model_family, model_version)` pair in the caller's tenant.
 */
export const POST = route("POST /api/ml/observability/recalibrate", async (req: NextRequest) => {
  const authed = await requireTenantAdmin(req);
  if ("response" in authed) return authed.response;

  const read = await readJsonBody(req);
  if ("response" in read) return read.response;
  const parsed = MlAdminModelActionPayload.safeParse(read.body);
  if (!parsed.success) return invalidRequest(parsed.error);

  const signer = loadSnapshotSigner();
  if (!signer) {
    return NextResponse.json(
      { error: "Snapshot signer is not configured" },
      { status: 503 }
    );
  }

  const { model_family: modelFamily, model_version: modelVersion } = parsed.data;
  const outcome = await db.transaction(async (tx) => {
    await takeMlSiteThresholdLock(tx, authed.tenantId, modelFamily, modelVersion);
    await clearSiteCalibrationHold(tx, authed.tenantId, modelFamily, modelVersion);
    const result = await publishSiteThreshold(
      tx,
      authed.tenantId,
      modelFamily,
      modelVersion,
      signer,
      new Date(),
      { ...mlCalibrationParamsFromEnv(process.env), respectHold: false }
    );
    await recordAudit(tx, {
      tenantId: authed.tenantId,
      userId: authed.userId,
      action: "ml.calibration.recalibrate",
      resource: `ml_site_thresholds/${modelFamily}:${modelVersion}`,
      details: result,
    });
    return result;
  });

  return NextResponse.json({ outcome });
});
