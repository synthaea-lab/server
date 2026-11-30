import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { cases, detections } from "@/lib/db/schema";
import { requireTenantMember } from "@/lib/access/admin-auth";
import { NotFound, route } from "@/lib/http/handler";
import { caseSubgraph, sortGraph } from "@/lib/graph";

/**
 * GET /api/cases/[id]/graph
 *
 * This case's subgraph (issue #72): every host, process, file, network
 * endpoint/domain and identity its detections' events name, and the edges
 * between them. See `lib/graph.ts` for what it is built from and why.
 *
 * Response: { nodes: GraphNode[], edges: GraphEdge[] }
 */
export const GET = route(
  "GET /api/cases/[id]/graph",
  async (req: NextRequest, { params }: { params: { id: string } }) => {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { tenantId } = authed;
    const caseId = params.id;

    // `tenantId` repeated on the relation filter, not left to the `caseId`
    // match alone: nothing in this codebase can actually attach another
    // tenant's detection to this tenant's case today (the grouping cron
    // groups a tenant's own detections into that tenant's own cases), but
    // this route does not need to stay correct only because of that — a
    // future bug elsewhere must not become a cross-tenant graph leak here
    // (caught by the integration test below forcing exactly that shape).
    const case_ = await db.query.cases.findFirst({
      where: and(eq(cases.id, caseId), eq(cases.tenantId, tenantId)),
      columns: { id: true },
      with: {
        detections: { where: eq(detections.tenantId, tenantId), columns: { agentId: true, event: true, timestamp: true } },
      },
    });
    if (!case_) throw new NotFound("Case not found");

    return NextResponse.json(sortGraph(caseSubgraph(case_.detections)));
  }
);
