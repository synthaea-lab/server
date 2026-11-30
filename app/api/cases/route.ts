import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { cases as casesTable } from "@/lib/db/schema";
import { CaseStatusSchema, SeveritySchema } from "@/lib/domain";
import { requireTenantMember } from "@/lib/access/admin-auth";
import { route } from "@/lib/http/handler";
import { parseLimit, parseQuery } from "@/lib/http/query";

const CaseListQuerySchema = z.object({
  status: CaseStatusSchema.optional(),
  severity: SeveritySchema.optional(),
});

export const GET = route("GET /api/cases", async (req: NextRequest) => {
  const authed = requireTenantMember(req);
  if ("response" in authed) return authed.response;
  const { tenantId } = authed;
  const { searchParams } = new URL(req.url);

  const parsed = parseQuery(searchParams, CaseListQuerySchema);
  if ("response" in parsed) return parsed.response;
  const { status, severity } = parsed.query;

  const cases = await db
    .select()
    .from(casesTable)
    .where(
      and(
        eq(casesTable.tenantId, tenantId),
        status ? eq(casesTable.status, status) : undefined,
        severity ? eq(casesTable.severity, severity) : undefined
      )
    )
    .orderBy(desc(casesTable.createdAt))
    .limit(parseLimit(searchParams, { fallback: 50, max: 1000 }));

  return NextResponse.json({ cases });
});
