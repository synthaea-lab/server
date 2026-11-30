import { asc, eq } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { authMember } from "@/lib/db/schema";

/**
 * The organization a new session starts in: the user's first membership, by when it was made.
 * better-auth leaves a new session without an active organization, and the console has no
 * organization switcher yet, so without this every sign-in landed on "No organization selected"
 * until something called `organization/set-active`. Null for a user who belongs to none.
 */
export async function defaultOrganizationId(db: Executor, userId: string): Promise<string | null> {
  const [membership] = await db
    .select({ organizationId: authMember.organizationId })
    .from(authMember)
    .where(eq(authMember.userId, userId))
    .orderBy(asc(authMember.createdAt), asc(authMember.id))
    .limit(1);
  return membership?.organizationId ?? null;
}
