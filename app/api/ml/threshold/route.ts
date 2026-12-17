import { NextRequest, NextResponse } from "next/server";
import { authenticateAgent } from "@/lib/access/agent-auth";
import { db } from "@/lib/db";
import { SiteCalibrationManifest } from "@/lib/content/ml-site-calibration";
import {
  loadStoredSiteThreshold,
  MlThresholdQuery,
} from "@/lib/content/ml-site-threshold-publish";

/**
 * GET /api/ml/threshold?model_family=correlation-gbm-linux&model_version=0.1.0
 * Agent endpoint: returns the latest Ed25519-signed per-site ML threshold manifest
 * for the agent's own tenant and requested model. Returns 404 when none is active
 * (uncalibrated or reset by an admin) so agents with hot-reset sync revert to the
 * shipped model default on their next poll.
 *
 * Authentication: nginx proxy secret + mTLS + enrolled agent (`authenticateAgent`).
 */
export async function GET(req: NextRequest) {
  try {
    const authenticated = await authenticateAgent(req);
    if ("response" in authenticated) return authenticated.response;
    const { agent } = authenticated;

    const url = req.nextUrl;
    const parsedQuery = MlThresholdQuery.safeParse({
      model_family: url.searchParams.get("model_family") ?? undefined,
      model_version: url.searchParams.get("model_version") ?? undefined,
    });
    if (!parsedQuery.success) {
      return NextResponse.json(
        { error: "Invalid query parameters", details: parsedQuery.error.issues[0]?.message },
        { status: 400 }
      );
    }

    const raw = await loadStoredSiteThreshold(
      db,
      agent.tenantId,
      parsedQuery.data.model_family,
      parsedQuery.data.model_version
    );
    if (raw === null) {
      return NextResponse.json({ error: "No site threshold published" }, { status: 404 });
    }

    // A stored row that no longer parses is a server fault, not something to hand an agent.
    const manifest = SiteCalibrationManifest.safeParse(raw);
    if (!manifest.success) {
      console.error("Stored ML site threshold manifest is invalid:", manifest.error.message);
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
    return NextResponse.json(manifest.data);
  } catch (error) {
    console.error("ML site threshold fetch error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
