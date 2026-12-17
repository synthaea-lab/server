import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireTenantAdmin } from "@/lib/access/admin-auth";
import { recordAudit } from "@/lib/audit";
import { invalidRequest, route } from "@/lib/http/handler";
import { readJsonBody } from "@/lib/http/json-body";
import {
  MlAdminModelActionPayload,
  deleteSiteThreshold,
  takeMlSiteThresholdLock,
} from "@/lib/content/ml-site-threshold-publish";

/**
 * POST /api/ml/observability/reset
 * Admin endpoint: delete the active per-site ML threshold override for one
 * `(model_family, model_version)` pair. Temporary until the next scheduled
 * calibration run; agents with hot-reset sync clear their cached override on
 * their next poll (HTTP 404).
 */
export const POST = route("POST /api/ml/observability/reset", async (req: NextRequest) => {
  const authed = await requireTenantAdmin(req);
  if ("response" in authed) return authed.response;

  const read = await readJsonBody(req);
  if ("response" in read) return read.response;
  const parsed = MlAdminModelActionPayload.safeParse(read.body);
  if (!parsed.success) return invalidRequest(parsed.error);

  const { model_family: modelFamily, model_version: modelVersion } = parsed.data;

  const { deleted } = await db.transaction(async (tx) => {
    await takeMlSiteThresholdLock(tx, authed.tenantId, modelFamily, modelVersion);
    const result = await deleteSiteThreshold(tx, authed.tenantId, modelFamily, modelVersion);
    await recordAudit(tx, {
      tenantId: authed.tenantId,
      userId: authed.userId,
      action: "ml.calibration.reset",
      resource: `ml_site_thresholds/${modelFamily}:${modelVersion}`,
      details: { modelFamily, modelVersion, deleted: result.deleted },
    });
    return result;
  });

  return NextResponse.json({
    status: "reset",
    deleted,
    modelFamily,
    modelVersion,
  });
});
