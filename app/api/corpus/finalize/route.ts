import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireTenantAdmin } from "@/lib/access/admin-auth";
import { z } from "zod";
import { finalizeCorpus, type FinalizeCorpusOutcome } from "@/lib/ingest/corpus";
import { invalidRequest } from "@/lib/http/handler";
import { readJsonBody } from "@/lib/http/json-body";

const FinalizeSchema = z.object({
  version: z.number().int().min(1),
});

/**
 * POST /api/corpus/finalize
 * Admin endpoint: Finalize corpus version and export to JSONL
 *
 * Authentication: better-auth session, `owner` or `admin` member of the tenant (#837)
 * Request body: { version: number }
 * Response: { status: "finalized", version, sampleCount, exportUrl, exportSha256 }
 */
export async function POST(req: NextRequest) {
  try {
    const authed = await requireTenantAdmin(req);
    if ("response" in authed) return authed.response;
    const { tenantId, userId } = authed;

    const read = await readJsonBody(req);
    if ("response" in read) return read.response;
    const validation = FinalizeSchema.safeParse(read.body);
    if (!validation.success) return invalidRequest(validation.error);
    const { version: versionNumber } = validation.data;

    return finalizeResponse(versionNumber, await finalizeCorpus(prisma, { tenantId, userId, versionNumber }));
  } catch (error) {
    console.error("Corpus finalize error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

function finalizeResponse(versionNumber: number, finalized: FinalizeCorpusOutcome): NextResponse {
  switch (finalized.outcome) {
    case "notFound":
      return NextResponse.json({ error: "Corpus version not found" }, { status: 404 });
    case "notCollecting":
      return conflict(
        finalized.status === "finalizing" ? "Corpus finalize in progress" : "Corpus already finalized",
        `Version ${versionNumber} is already in status: ${finalized.status}`
      );
    case "claimLost":
      return conflict("Corpus finalize in progress", `Version ${versionNumber} was taken over by another finalize`);
    case "finalized":
      return NextResponse.json({ status: "finalized", version: versionNumber, ...finalized.exported });
  }
}

function conflict(error: string, message: string): NextResponse {
  return NextResponse.json({ error, message }, { status: 409 });
}
