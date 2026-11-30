import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireTenantMember } from "@/lib/access/admin-auth";
import { loadFleetCase } from "@/lib/cases/fleet-case-load";
import { CaseStatusChangeSchema, changeCaseStatus } from "@/lib/cases/status-change";
import { NotFound, route } from "@/lib/http/handler";

/**
 * GET /api/fleet-cases/[id] — one fleet case with its entities, its hosts and its detections
 * (oldest first, at most 200). Another tenant's fleet case is a 404, not a 403.
 */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { tenantId } = authed;
    const found = await loadFleetCase(prisma, tenantId, params.id);
    if (!found) return NextResponse.json({ error: "Fleet case not found" }, { status: 404 });
    return NextResponse.json(found);
  } catch (error) {
    console.error("Fleet case detail error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * PATCH { status }: an analyst's verdict on the fleet case (open, investigating, resolved,
 * false_positive), recorded in the audit log with the status it replaced. Any member of the tenant
 * may set it: triage is the job of every analyst, not an administrative change.
 *
 * Response: { status, changed }; `changed` is false when the fleet case already had that status.
 */
export const PATCH = route(
  "PATCH /api/fleet-cases/[id]",
  async (req: NextRequest, { params }: { params: { id: string } }) => {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { status } = CaseStatusChangeSchema.parse(await req.json().catch(() => null));
    const outcome = await changeCaseStatus(prisma, { ...authed, kind: "fleet_case", id: params.id, status });
    if (!outcome.found) throw new NotFound("Fleet case not found");
    return NextResponse.json({ status: outcome.to, changed: outcome.changed });
  }
);
