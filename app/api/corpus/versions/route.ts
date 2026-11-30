import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { corpusVersions } from "@/lib/db/schema";
import { requireTenantMember } from "@/lib/access/admin-auth";
import { parseLimit } from "@/lib/http/query";

/**
 * GET /api/corpus/versions
 * Admin endpoint: List corpus versions for tenant
 *
 * Query params:
 * - status: Filter by status (collecting, finalizing, finalized, archived)
 * - limit: Number of results (default: 50, max: 1000)
 *
 * Response: { versions: CorpusVersion[] }
 */
export async function GET(req: NextRequest) {
  try {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { tenantId } = authed;
    const { searchParams } = new URL(req.url);

    const status = searchParams.get("status");

    const versions = await db
      .select({
        id: corpusVersions.id,
        version: corpusVersions.version,
        sampleCount: corpusVersions.sampleCount,
        exportUrl: corpusVersions.exportUrl,
        exportSha256: corpusVersions.exportSha256,
        status: corpusVersions.status,
        collectionStart: corpusVersions.collectionStart,
        collectionEnd: corpusVersions.collectionEnd,
        createdAt: corpusVersions.createdAt,
      })
      .from(corpusVersions)
      // An empty `status` filters nothing, as before.
      .where(and(eq(corpusVersions.tenantId, tenantId), status ? eq(corpusVersions.status, status) : undefined))
      .orderBy(desc(corpusVersions.version))
      .limit(parseLimit(searchParams, { fallback: 50, max: 1000 }));

    return NextResponse.json({ versions });
  } catch (error) {
    console.error("Corpus versions query error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
