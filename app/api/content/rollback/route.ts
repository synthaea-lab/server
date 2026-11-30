import { NextRequest, NextResponse } from "next/server";
import type { ContentRelease, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireTenantAdmin } from "@/lib/access/admin-auth";
import { z } from "zod";
import { RingSchema } from "@/lib/content/rings";
import { recordAudit } from "@/lib/audit";
import { invalidRequest } from "@/lib/http/handler";
import { readJsonBody } from "@/lib/http/json-body";
import {
  correctiveReleaseAdvice,
  findRollbackReleases,
  lockContentRing,
  type CorrectiveReleaseAdvice,
  type RollbackReleases,
} from "@/lib/content/rollback";

const RollbackSchema = z.object({
  ring: RingSchema,
  targetVersion: z.number().int().min(1).optional(),
  reason: z.string().optional(),
});

type RollbackRequest = z.infer<typeof RollbackSchema> & { tenantId: string; userId: string };

type RolledBack = {
  rolledBackRelease: ContentRelease;
  activatedRelease: ContentRelease;
  advice: CorrectiveReleaseAdvice;
};

type RollbackRefusal = Extract<RollbackReleases, { error: string }>;

/**
 * POST /api/content/rollback
 * Admin endpoint: Rollback content deployment to previous version
 *
 * Marks current release as "rolled_back" and activates a previous release.
 * If targetVersion is not specified, rolls back to the immediate previous version.
 *
 * This only helps agents that have not applied the rolled-back release yet: an agent never
 * goes to a lower release number, so one that already applied it stays on it. The
 * response says so and names the corrective release that withdraws the content from them.
 *
 * Authentication: better-auth session, `owner` or `admin` member of the tenant (#803)
 * Request body: { ring, targetVersion?, reason? }
 * Response: { status: "rolled_back", previousRelease, activeRelease, correctiveRelease }
 */
export async function POST(req: NextRequest) {
  try {
    const authed = await requireTenantAdmin(req);
    if ("response" in authed) return authed.response;
    const read = await readJsonBody(req);
    if ("response" in read) return read.response;
    const validation = RollbackSchema.safeParse(read.body);
    if (!validation.success) return invalidRequest(validation.error);

    // The reads and the writes run in one transaction under the ring's lock: a failure between
    // the two status updates must not leave the ring with no active release, a rollback must not
    // land without its audit row, and two rollbacks of a ring must not act on the same read.
    const outcome = await prisma.$transaction((tx) =>
      rollBackRing(tx, { tenantId: authed.tenantId, userId: authed.userId, ...validation.data })
    );
    if ("error" in outcome) {
      return NextResponse.json({ error: outcome.error }, { status: outcome.status });
    }
    return NextResponse.json({
      status: "rolled_back",
      previousRelease: outcome.rolledBackRelease,
      activeRelease: outcome.activatedRelease,
      correctiveRelease: outcome.advice,
    });
  } catch (error) {
    console.error("Content rollback error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

/** Retires the ring's current release, reactivates the target and audits it, all in `tx`. */
async function rollBackRing(tx: Prisma.TransactionClient, request: RollbackRequest): Promise<RolledBack | RollbackRefusal> {
  const { tenantId, userId, ring, targetVersion, reason } = request;
  await lockContentRing(tx, tenantId, ring);

  const found = await findRollbackReleases(tx, { tenantId, ring, targetVersion });
  if ("error" in found) return found;
  const { currentRelease, targetRelease } = found;

  const advice = correctiveReleaseAdvice(
    await highestReleaseVersion(tx, tenantId, ring, currentRelease.releaseVersion),
    targetRelease.releaseVersion,
  );
  const rolledBackRelease = await tx.contentRelease.update({
    where: { id: currentRelease.id },
    data: { status: "rolled_back" },
  });
  const activatedRelease = await tx.contentRelease.update({
    where: { id: targetRelease.id },
    data: { status: "active" },
  });

  await recordAudit(tx, {
    tenantId,
    userId,
    action: "content.release.rollback",
    resource: `content_releases/${currentRelease.id}`,
    details: {
      ring,
      fromVersion: currentRelease.releaseVersion,
      toVersion: targetRelease.releaseVersion,
      reason: reason || "Manual rollback",
      correctiveReleaseVersion: advice.releaseVersion,
    },
  });
  return { rolledBackRelease, activatedRelease, advice };
}

/**
 * The highest release number of the ring, rolled back ones included: the corrective release
 * must beat every release of the ring, not only the active one.
 */
async function highestReleaseVersion(
  tx: Prisma.TransactionClient,
  tenantId: string,
  ring: string,
  currentVersion: number
): Promise<number> {
  const highest = await tx.contentRelease.findFirst({
    where: { tenantId, ring },
    orderBy: { releaseVersion: "desc" },
    select: { releaseVersion: true },
  });
  return highest?.releaseVersion ?? currentVersion;
}
