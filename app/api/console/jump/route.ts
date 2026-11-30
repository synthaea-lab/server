import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireTenantMember } from "@/lib/access/admin-auth";
import { route } from "@/lib/http/handler";
import { findJumpTargets, jumpQuery } from "@/lib/console/jump";

/**
 * GET /api/console/jump?q= — the command bar's answers: the tenant's hosts, cases and hunts whose
 * name holds `q`. Response: { targets: [{ kind, label, detail, href }] }; empty without a query.
 */
export const GET = route("GET /api/console/jump", async (req: NextRequest) => {
  const authed = requireTenantMember(req);
  if ("response" in authed) return authed.response;
  const text = jumpQuery(new URL(req.url).searchParams.get("q"));
  return NextResponse.json({ targets: text ? await findJumpTargets(prisma, authed.tenantId, text) : [] });
});
