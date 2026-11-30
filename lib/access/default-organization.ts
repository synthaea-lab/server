import type { PrismaClient } from "@prisma/client";

/**
 * The organization a new session starts in: the user's first membership, by when it was made.
 * better-auth leaves a new session without an active organization, and the console has no
 * organization switcher yet, so without this every sign-in landed on "No organization selected"
 * until something called `organization/set-active`. Null for a user who belongs to none.
 */
export async function defaultOrganizationId(db: Pick<PrismaClient, "member">, userId: string): Promise<string | null> {
  const membership = await db.member.findFirst({
    where: { userId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { organizationId: true },
  });
  return membership?.organizationId ?? null;
}
