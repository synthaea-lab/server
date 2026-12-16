import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireTenantAdmin } from "@/lib/access/admin-auth";
import { recordAudit } from "@/lib/audit";
import { invalidRequest, route } from "@/lib/http/handler";
import { readJsonBody } from "@/lib/http/json-body";
import {
  MlThresholdQuery,
  deleteSiteThreshold,
} from "@/lib/content/ml-site-threshold-publish";

/**
 * POST /api/ml/observability/reset
 * Admin endpoint: delete the active per-site ML threshold override for one
 * `(model_family, model_version)` pair so agents fall back to the shipped default.
 */
export const POST = route("POST /api/ml/observability/reset", async (req: NextRequest) => {
  const authed = await requireTenantAdmin(req);
  if ("response" in authed) return authed.response;

  const read = await readJsonBody(req);
  if ("response" in read) return read.response;
  const parsed = MlThresholdQuery.safeParse(read.body);
  if (!parsed.success) return invalidRequest(parsed.error);

  const { model_family: modelFamily, model_version: modelVersion } = parsed.data;

  const { deleted } = await db.transaction(async (tx) => {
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
