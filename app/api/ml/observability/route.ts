import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireTenantMember } from "@/lib/access/admin-auth";
import { route } from "@/lib/http/handler";
import { loadMlCalibrationObservability } from "@/lib/content/ml-site-observability";
import { mlCalibrationParamsFromEnv } from "@/lib/content/ml-site-threshold-publish";

/**
 * GET /api/ml/observability
 * Tenant-scoped ML site calibration & drift summary: active recalibrated threshold vs
 * shipped default, host/process coverage, last calibration timestamp, expiry window, and
 * drift/expiry alerts.
 */
export const GET = route("GET /api/ml/observability", async (req: NextRequest) => {
  const authed = requireTenantMember(req);
  if ("response" in authed) return authed.response;

  const { retentionDays } = mlCalibrationParamsFromEnv(process.env);
  const data = await loadMlCalibrationObservability(db, authed.tenantId, new Date(), {
    retentionDays,
  });
  return NextResponse.json(data);
});
