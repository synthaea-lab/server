import { and, eq } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { authMember } from "@/lib/db/schema";

/**
 * The stored `Member.role` of a user in a tenant's organization, or `null` when the user is not a
 * member. The one membership lookup behind both the admin-only routes (`requireTenantAdmin`) and
 * the console pages that decide what to show (`requireConsoleTenant`). Read the role with
 * `isAdminRole`, never by comparing the string.
 */
export async function memberRole(db: Executor, tenantId: string, userId: string): Promise<string | null> {
  const [member] = await db
    .select({ role: authMember.role })
    .from(authMember)
    .where(and(eq(authMember.organizationId, tenantId), eq(authMember.userId, userId)))
    .limit(1);
  return member?.role ?? null;
}
