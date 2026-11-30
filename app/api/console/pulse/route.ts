import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireTenantMember } from "@/lib/access/admin-auth";
import { route } from "@/lib/http/handler";
import { tenantPulse } from "@/lib/console/pulse";

/**
 * GET /api/console/pulse — `{ pulse }`, a string that changes when the tenant's detections, cases,
 * fleet cases or hosts change. The console's live pages poll it and refresh when it moves.
 */
export const GET = route("GET /api/console/pulse", async (req: NextRequest) => {
  const authed = requireTenantMember(req);
  if ("response" in authed) return authed.response;
  return NextResponse.json({ pulse: await tenantPulse(prisma, authed.tenantId) }, { headers: { "Cache-Control": "no-store" } });
});
