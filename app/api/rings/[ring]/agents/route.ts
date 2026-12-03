import { and, eq, type SQL } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { agents } from "@/lib/db/schema";
import { requireTenantMember } from "@/lib/access/admin-auth";
import { parseLimit, parseQuery } from "@/lib/http/query";
import { RINGS, isRing } from "@/lib/content/rings";
import { SILENCE_THRESHOLD_MS } from "@/lib/fleet/health";
import { byLastContact, heardSince, silentSince } from "@/lib/fleet/silence";

/** The heartbeat states this route filters on: a recent beacon, or none for `SILENCE_THRESHOLD_MS`. */
const HEARTBEAT_FILTERS = ["healthy", "silent"] as const;
type HeartbeatFilter = (typeof HEARTBEAT_FILTERS)[number];

const AgentListQuerySchema = z.object({
  status: z.enum(HEARTBEAT_FILTERS).optional(),
});

/**
 * GET /api/rings/{ring}/agents
 * List all agents in a specific ring (tenant-scoped)
 *
 * Query params:
 * - status: "healthy" | "silent" (filter by heartbeat status)
 * - limit: number (default: 100, max: 1000)
 *
 * Response: { ring: string, agents: Agent[], count: number }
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

    // Validate ring parameter
    if (!isRing(ring)) {
      return NextResponse.json(
        { error: "Invalid ring", validRings: RINGS },
        { status: 400 }
      );
    }

    const { searchParams } = new URL(req.url);
    const parsed = parseQuery(searchParams, AgentListQuerySchema);
    if ("response" in parsed) return parsed.response;

    const listed = await db
      .select({
        id: agents.id,
        enrollmentId: agents.enrollmentId,
        hostname: agents.hostname,
        version: agents.version,
        ring: agents.ring,
        lastSeen: agents.lastSeen,
        createdAt: agents.createdAt,
      })
      .from(agents)
      .where(and(eq(agents.tenantId, tenantId), eq(agents.ring, ring), heartbeatFilter(parsed.query.status)))
      .orderBy(byLastContact)
      .limit(parseLimit(searchParams, { fallback: 100, max: 1000 }));

    return NextResponse.json({
      ring,
      agents: listed,
      count: listed.length,
    });
  } catch (error) {
    console.error("Ring agents query error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

/**
 * The `status` filter: `healthy` heartbeat within `SILENCE_THRESHOLD_MS`, `silent` did not (an
 * agent that never sent one counts from its enrollment, and its `lastSeen` is null); no
 * filter when `status` is absent (an unknown value is already refused by the query schema).
 */
function heartbeatFilter(status: HeartbeatFilter | undefined): SQL | undefined {
  const threshold = new Date(Date.now() - SILENCE_THRESHOLD_MS);
  if (status === "healthy") return heardSince(threshold);
  if (status === "silent") return silentSince(threshold);
  return undefined;
}
