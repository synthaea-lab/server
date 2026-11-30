import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { agents } from "@/lib/db/schema";
import { requireTenantAdmin, requireTenantMember } from "@/lib/access/admin-auth";
import { z } from "zod";
import { RingSchema } from "@/lib/content/rings";
import { assignAgentRing } from "@/lib/fleet/ring-assignment";
import { invalidRequest } from "@/lib/http/handler";
import { readJsonBody } from "@/lib/http/json-body";

const RingAssignmentSchema = z.object({
  ring: RingSchema,
});

/**
 * POST /api/agents/{agentId}/ring
 * Assign an agent to a canary ring (admin-only, tenant-scoped)
 *
 * Authentication: better-auth session, `owner` or `admin` member of the tenant (#837)
 * Request body: { ring: "canary_0" | "canary_1" | "canary_2" | "prod" }
 * Response: { status: "ok", agent: Agent, previousRing: string }
 */
export async function POST(
  req: NextRequest,
  { params }: { params: { agentId: string } }
) {
  try {
    const authed = await requireTenantAdmin(req);
    if ("response" in authed) return authed.response;
    const { tenantId, userId } = authed;

    const read = await readJsonBody(req);
    if ("response" in read) return read.response;
    const validation = RingAssignmentSchema.safeParse(read.body);
    if (!validation.success) return invalidRequest(validation.error);

    const assigned = await assignAgentRing(db, {
      tenantId,
      userId,
      agentId: params.agentId,
      ring: validation.data.ring,
    });
    if (assigned.outcome === "notFound") {
      return NextResponse.json({ error: "Agent not found" }, { status: 404 });
    }
    return NextResponse.json({ status: "ok", agent: assigned.agent, previousRing: assigned.previousRing });
  } catch (error) {
    console.error("Ring assignment error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

/**
 * GET /api/agents/{agentId}/ring
 * Query current ring assignment for an agent
 *
 * Response: { ring: string, assignedAt: string }
 */
export async function GET(
  req: NextRequest,
  { params }: { params: { agentId: string } }
) {
  try {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { tenantId } = authed;
    const { agentId } = params;

    const [agent] = await db
      .select({ ring: agents.ring, createdAt: agents.createdAt })
      .from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.tenantId, tenantId)))
      .limit(1);

    if (!agent) {
      return NextResponse.json(
        { error: "Agent not found" },
        { status: 404 }
      );
    }

    return NextResponse.json({
      ring: agent.ring,
      assignedAt: agent.createdAt.toISOString(),
    });
  } catch (error) {
    console.error("Ring query error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
