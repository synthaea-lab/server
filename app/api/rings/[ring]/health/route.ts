import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireTenantMember } from "@/lib/access/admin-auth";
import { RINGS, isRing } from "@/lib/content/rings";
import { latestContentRelease, loadRingActivity, ringHealthSummary } from "@/lib/fleet/ring-health";

/**
 * GET /api/rings/{ring}/health
 * Admin endpoint: Get health metrics for a ring
 *
 * Authentication: better-auth session
 * Response: {
 *   ring: string,
 *   totalAgents: number,
 *   healthyAgents: number,
 *   silentAgents: number,
 *   silentRate: number,
 *   contentRelease: { releaseVersion, status, releasedAt } for the latest release,
 *   recentDetections: number,
 *   falsePositives: number,
 *   healthStatus: "healthy" | "degraded" | "unhealthy"
 * }
 */
export async function GET(
  req: NextRequest,
  { params }: { params: { ring: string } }
) {
  try {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { tenantId } = authed;
    const { ring } = params;

    if (!isRing(ring)) {
      return NextResponse.json(
        { error: "Invalid ring", validRings: RINGS },
        { status: 400 }
      );
    }

    const activity = await loadRingActivity(prisma, tenantId, ring, new Date());
    const contentRelease = await latestContentRelease(prisma, tenantId, ring);
    const { silentAgents, silentRate, healthStatus } = ringHealthSummary(activity);
    return NextResponse.json({
      ring,
      totalAgents: activity.totalAgents,
      healthyAgents: activity.healthyAgents,
      silentAgents,
      silentRate,
      contentRelease,
      recentDetections: activity.recentDetections,
      falsePositives: activity.falsePositives,
      healthStatus,
    });
  } catch (error) {
    console.error("Ring health query error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
