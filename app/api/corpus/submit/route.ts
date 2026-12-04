import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { authenticateAgent } from "@/lib/access/agent-auth";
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
 * Authentication: nginx proxy secret + mTLS + enrolled agent (`authenticateAgent`). The tenant
 * comes from the agent's certificate, never from the request.
 * Request body: { corpusVersion: number, samples: Array<CorpusSample> }
 * Response: { status: "accepted", samplesAccepted: number }
 */
export async function POST(req: NextRequest) {
  try {
    const authenticated = await authenticateAgent(req);
    if ("response" in authenticated) return authenticated.response;
    const { agent } = authenticated;

    const read = await readJsonBody(req);
    if ("response" in read) return read.response;
    const validation = CorpusSubmissionSchema.safeParse(read.body);
    if (!validation.success) return invalidRequest(validation.error);
    const { corpusVersion, samples } = validation.data;

    const result = await submitSamples(db, agent, { corpusVersion, samples });
    return submitResponse({ corpusVersion, samplesAccepted: samples.length }, result);
  } catch (error) {
    console.error("Corpus submission error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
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
