import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { authenticateAgent, type AuthenticatedAgent } from "@/lib/access/agent-auth";
import { z } from "zod";
import { parseDetectionPayload, type StoredDetectionPayload } from "@/lib/ingest/detection-payload";
import { parseIngestKey, storeDetection, type DetectionStoreOutcome } from "@/lib/ingest/detection-store";
import { acceptedOutcome, recordIngest, refusedOutcome, lagOf, type IngestOutcome } from "@/lib/ingest/stats";

/** A request carries one detection, so every outcome counts one received. */
const DETECTIONS_PER_REQUEST = 1;

/** Thrown when the body cannot be read as JSON: the agent's fault, a 400, not a 500. */
class MalformedJsonBody extends Error {
  constructor(cause: unknown) {
    super("Body is not valid JSON", { cause });
    this.name = new.target.name;
  }
}

/**
 * POST /api/ingest/detection
 * Agent endpoint: one `schema::Detection` (or the legacy shape), optionally keyed by an
 * `Idempotency-Key` UUID so a retry is acknowledged instead of stored twice.
 */
export async function POST(req: NextRequest) {
  // Known once the certificate is checked: a refusal or failure after that is counted for it (#899).
  let known: AuthenticatedAgent | null = null;
  try {
    const auth = await authenticateAgent(req);
    if ("response" in auth) return auth.response;
    known = auth.agent;
    return await ingestDetection(req, known);
  } catch (error) {
    console.error("Detection ingest error:", error);
    const refusal = refusalFor(error);
    if (known) await countIngest(known, refusedOutcome(refusal.status, DETECTIONS_PER_REQUEST));
    return NextResponse.json(refusal.body, { status: refusal.status });
  }
}

async function ingestDetection(req: NextRequest, agent: AuthenticatedAgent): Promise<NextResponse> {
  const body = await readJsonBody(req);
  const detection = parseDetectionPayload(body);
  const key = parseIngestKey(req.headers.get("Idempotency-Key"), body);
  const outcome = await storeDetection(prisma, agent, detection, key);
  return answerOutcome(outcome, agent, detection);
}

async function readJsonBody(req: NextRequest): Promise<unknown> {
  try {
    return await req.json();
  } catch (error) {
    throw new MalformedJsonBody(error);
  }
}

async function answerOutcome(
  outcome: DetectionStoreOutcome,
  agent: AuthenticatedAgent,
  detection: StoredDetectionPayload
): Promise<NextResponse> {
  switch (outcome.kind) {
    case "stored": {
      const now = new Date();
      await countIngest(agent, acceptedOutcome(DETECTIONS_PER_REQUEST, 0, lagOf([detection.timestamp], now)), now);
      return NextResponse.json({ status: "accepted" });
    }
    case "replayed":
      // A replay the server already had: taken, and not late (it was counted the first time).
      await countIngest(agent, acceptedOutcome(DETECTIONS_PER_REQUEST, 0, null));
      return NextResponse.json({ status: "accepted" });
    case "keyConflict":
      await countIngest(agent, refusedOutcome(409, DETECTIONS_PER_REQUEST));
      return NextResponse.json(
        { error: "Idempotency key reused for a different detection" },
        { status: 409 }
      );
  }
}

type Refusal = { status: number; body: Record<string, unknown> };

/** The answer to an error the ingest threw: the agent's fault is a 400, anything else a 500. */
function refusalFor(error: unknown): Refusal {
  if (error instanceof MalformedJsonBody) {
    return { status: 400, body: { error: error.message } };
  }
  if (error instanceof z.ZodError) {
    return { status: 400, body: { error: "Invalid payload", details: error.errors } };
  }
  return { status: 500, body: { error: "Internal server error" } };
}

function countIngest(agent: AuthenticatedAgent, outcome: IngestOutcome, now = new Date()): Promise<void> {
  return recordIngest(prisma, agent.tenantId, agent.id, "detection", outcome, now);
}
