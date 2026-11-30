import { NextRequest, NextResponse } from "next/server";
import { db, type Tx } from "@/lib/db";
import { contentReleases } from "@/lib/db/schema";
import { requireTenantAdmin } from "@/lib/access/admin-auth";
import { z } from "zod";
import { RingSchema } from "@/lib/content/rings";
import { recordAudit } from "@/lib/audit";
import { lockContentRing } from "@/lib/content/rollback";
import { newestRelease, setReleaseStatus, type Release } from "@/lib/content/release-store";
import { invalidRequest } from "@/lib/http/handler";
import { readJsonBody } from "@/lib/http/json-body";

const HaltSchema = z.object({
  ring: RingSchema,
  reason: z.string().optional(),
});

/**
 * POST /api/content/halt
 * Admin endpoint: Halt content deployment for a ring
 *
 * Marks the latest active release as "halted". Agents will stop fetching
 * new content for this ring until it's resumed or rolled back.
 *
 * Authentication: better-auth session, owner/admin member of the tenant (#803)
 * Request body: { ring, reason? }
 * Response: { status: "halted", release: ContentRelease }
 */
export async function POST(req: NextRequest) {
  try {
    const authed = await requireTenantAdmin(req);
    if ("response" in authed) return authed.response;
    const { tenantId, userId } = authed;

    const read = await readJsonBody(req);
    if ("response" in read) return read.response;
    const validation = HaltSchema.safeParse(read.body);
    if (!validation.success) return invalidRequest(validation.error);

    const { ring, reason } = validation.data;

    // One transaction under the ring's lock: a halt never lands without its audit row, and it
    // never races a rollback of the same ring.
    const haltedRelease = await db.transaction((tx) => haltRing(tx, { tenantId, userId, ring, reason }));

    if (!haltedRelease) {
      return NextResponse.json(
        { error: "No active release found for ring" },
        { status: 404 }
      );
    }

    return NextResponse.json({
      status: "halted",
      release: haltedRelease,
    });
  } catch (error) {
    console.error("Content halt error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

/** Halts the ring's latest active release and audits it, in `tx`; null when the ring has none. */
async function haltRing(
  tx: Tx,
  { tenantId, userId, ring, reason }: { tenantId: string; userId: string; ring: string; reason?: string }
): Promise<Release | null> {
  await lockContentRing(tx, tenantId, ring);

  const release = await newestRelease(tx, contentReleases, { tenantId, ring, statuses: ["active"] });
  if (!release) return null;

  const halted = await setReleaseStatus(tx, contentReleases, release.id, "halted");
  await recordAudit(tx, {
    tenantId,
    userId,
    action: "content.release.halt",
    resource: `content_releases/${release.id}`,
    details: {
      ring,
      releaseVersion: release.releaseVersion,
      reason: reason || "Manual halt",
    },
  });
  return halted;
}
