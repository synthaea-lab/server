import { NextRequest, NextResponse } from "next/server";
import { recordAudit } from "@/lib/audit";
import { db, type Tx } from "@/lib/db";
import { caseNarratives } from "@/lib/db/schema";
import { requireTenantMember } from "@/lib/access/admin-auth";
import { BadRequest, NotFound, route } from "@/lib/http/handler";
import { buildEvidenceGraph } from "@/assistant/evidence-graph";
import { generateNarrative, NarrativeGenerationError, type NarrativeResult } from "@/assistant/llm-client";

/**
 * POST /api/cases/[id]/narrative/regenerate
 *
 * Analyst-triggered (or system-triggered) case narration (issue #50).
 * Explicit action, not a side effect of viewing the case: an implicit
 * generate-on-GET would couple page loads to LLM latency/failures and
 * double-spend calls on repeated views.
 *
 * Response: { narrative: CaseNarrative }
 */
export const POST = route(
  "POST /api/cases/[id]/narrative/regenerate",
  async (req: NextRequest, { params }: { params: { id: string } }) => {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { tenantId, userId } = authed;
    const caseId = params.id;

    const graph = await buildEvidenceGraph(tenantId, caseId);
    if (!graph) throw new NotFound("Case not found");
    if (graph.items.length === 0) throw new BadRequest("Case has no evidence to narrate");

    const result = await generateNarrative(graph);

    const narrative = await db.transaction((tx) => storeNarrative(tx, { tenantId, userId, caseId }, result));

    return NextResponse.json({ narrative });
  },
  { onError: narrativeFailure }
);

type NarrationRequest = { tenantId: string; userId: string; caseId: string };

/** Stores the narrative and its audit row, which commit together. */
async function storeNarrative(tx: Tx, { tenantId, userId, caseId }: NarrationRequest, result: NarrativeResult) {
  const [narrative] = await tx
    .insert(caseNarratives)
    .values({
      tenantId,
      caseId,
      narrative: result.text,
      citations: result.citations,
      model: result.model,
      provider: result.provider,
      promptVersion: result.promptVersion,
      generatedBy: `user:${userId}`,
    })
    .returning();
  await recordAudit(tx, {
    tenantId,
    userId,
    action: "case.narrative.generate",
    resource: `cases/${caseId}`,
    details: {
      narrativeId: narrative.id,
      model: result.model,
      provider: result.provider,
      promptVersion: result.promptVersion,
      citationCount: result.citations.length,
    },
  });
  return narrative;
}

/** The LLM call failing is the upstream's fault, not ours: 502, not the generic 500. */
function narrativeFailure(error: unknown): NextResponse | undefined {
  if (!(error instanceof NarrativeGenerationError)) return undefined;
  console.error("Narrative generation error:", error.message);
  return NextResponse.json({ error: "Narrative generation failed" }, { status: 502 });
}
