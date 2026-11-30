import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { extractEnrollmentId } from "@/lib/access/tenant";
import { submitSamples, type SubmitSamplesResult } from "@/lib/ingest/corpus";
import { invalidRequest } from "@/lib/http/handler";
import { z } from "zod";
import { readJsonBody } from "@/lib/http/json-body";

const CorpusSampleSchema = z.object({
  timestamp: z.string().datetime(),
  eventType: z.string(),
  event: z.record(z.any()), // Normalized schema::Event
});

const CorpusSubmissionSchema = z.object({
  corpusVersion: z.number().int().min(1),
  samples: z.array(CorpusSampleSchema).min(1).max(1000), // Max 1000 samples per batch
});

/**
 * POST /api/corpus/submit
 * Agent endpoint: Submit benign telemetry samples for T3 corpus curation
 *
 * Authentication: mTLS (X-Client-Cert-Verified + X-Client-Cert-Subject)
 * Request body: { corpusVersion: number, samples: Array<CorpusSample> }
 * Response: { status: "accepted", samplesAccepted: number }
 */
export async function POST(req: NextRequest) {
  try {
    const agent = await enrolledAgent(req);
    if (agent instanceof NextResponse) return agent;

    const read = await readJsonBody(req);
    if ("response" in read) return read.response;
    const validation = CorpusSubmissionSchema.safeParse(read.body);
    if (!validation.success) return invalidRequest(validation.error);
    const { corpusVersion, samples } = validation.data;

    const result = await submitSamples(prisma, agent, { corpusVersion, samples });
    return submitResponse({ corpusVersion, samplesAccepted: samples.length }, result);
  } catch (error) {
    console.error("Corpus submission error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

/**
 * The enrolled agent the client certificate names, or the refusal. Checks the mTLS headers
 * only, not the proxy secret `authenticateAgent` also requires (SV-003).
 */
async function enrolledAgent(req: NextRequest): Promise<{ id: string; tenantId: string } | NextResponse> {
  const certVerified = req.headers.get("X-Client-Cert-Verified");
  const certSubject = req.headers.get("X-Client-Cert-Subject");
  if (certVerified !== "SUCCESS" || !certSubject) {
    return NextResponse.json(
      { error: "Unauthorized - mTLS authentication required" },
      { status: 401 }
    );
  }

  const enrollmentId = extractEnrollmentId(certSubject);
  if (!enrollmentId) {
    return NextResponse.json({ error: "Invalid certificate subject" }, { status: 400 });
  }

  const agent = await prisma.agent.findUnique({
    where: { enrollmentId },
    select: { id: true, tenantId: true },
  });
  return agent ?? NextResponse.json({ error: "Agent not enrolled" }, { status: 403 });
}

function submitResponse(
  submission: { corpusVersion: number; samplesAccepted: number },
  result: SubmitSamplesResult
): NextResponse {
  const { corpusVersion, samplesAccepted } = submission;
  switch (result.outcome) {
    case "versionGone":
      return NextResponse.json({ error: "Corpus version not found" }, { status: 404 });
    case "notCollecting":
      return NextResponse.json(
        {
          error: result.status === "finalizing" ? "Corpus version is being finalized" : "Corpus version is finalized",
          message: `Version ${corpusVersion} is no longer accepting samples (status: ${result.status})`,
        },
        { status: 409 }
      );
    case "accepted":
      return NextResponse.json({
        status: "accepted",
        samplesAccepted,
        corpusVersion,
        totalSamples: result.totalSamples,
      });
  }
}
