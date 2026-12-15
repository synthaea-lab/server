import { NextRequest, NextResponse } from "next/server";
import { authenticateAgent } from "@/lib/access/agent-auth";
import { db } from "@/lib/db";
import {
  MlScoreBatchPayload,
  recordMlScoreSamples,
} from "@/lib/content/ml-site-threshold-publish";

/**
 * POST /api/ml/scores
 * Agent endpoint: uploads a bounded batch of benign per-process ML correlation scores
 * for per-site threshold recalibration. Tenant and host identities come strictly from
 * the authenticated mTLS agent record, never from the request body.
 *
 * Authentication: nginx proxy secret + mTLS + enrolled agent (`authenticateAgent`).
 */
export async function POST(req: NextRequest) {
  try {
    const authenticated = await authenticateAgent(req);
    if ("response" in authenticated) return authenticated.response;
    const { agent } = authenticated;

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const parsed = MlScoreBatchPayload.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid score batch", details: parsed.error.issues[0]?.message },
        { status: 400 }
      );
    }

    const { accepted } = await recordMlScoreSamples(
      db,
      agent.tenantId,
      agent.id,
      parsed.data
    );
    return NextResponse.json({ status: "ok", accepted });
  } catch (error) {
    console.error("ML score batch ingest error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
