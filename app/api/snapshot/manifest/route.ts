import { NextRequest, NextResponse } from "next/server";
import { authenticateAgent } from "@/lib/access/agent-auth";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { commonSetSnapshots } from "@/lib/db/schema";
import { SnapshotManifest } from "@/lib/content/snapshot-manifest";

/**
 * GET /api/snapshot/manifest
 * Agent endpoint: the signed manifest of the agent's own tenant's common-set
 * snapshot. 404 when none has been published (signing not configured, or no build passed the
 * guards yet): the agent keeps what it has. The agent verifies the signature against the
 * `snapshot` key; the tenant comes from the certificate, never from the request.
 *
 * Authentication: nginx proxy secret + mTLS + enrolled agent (`authenticateAgent`).
 */
export async function GET(req: NextRequest) {
  try {
    const authenticated = await authenticateAgent(req);
    if ("response" in authenticated) return authenticated.response;
    const { agent } = authenticated;

    const [row] = await db
      .select({ manifest: commonSetSnapshots.manifest })
      .from(commonSetSnapshots)
      .where(eq(commonSetSnapshots.tenantId, agent.tenantId));
    if (!row) return NextResponse.json({ error: "No snapshot published" }, { status: 404 });
    // A row that no longer parses is a server fault, not something to hand an agent.
    const manifest = SnapshotManifest.safeParse(row.manifest);
    if (!manifest.success) {
      console.error("Stored snapshot manifest is invalid:", manifest.error.message);
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
    return NextResponse.json(manifest.data);
  } catch (error) {
    console.error("Snapshot manifest fetch error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
