import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { isAdminRole } from "@/lib/access/admin-auth";
import { memberRole } from "@/lib/access/members";
import { db, type Executor } from "@/lib/db";
import { authOrganization } from "@/lib/db/schema";

/** The tenant and user a console page renders for, from the session. */
export type ConsoleTenant = { tenantId: string; userId: string };

/** A `ConsoleTenant` that also says whether the user is an owner or admin of the tenant. */
export type ConsoleTenantWithRole = ConsoleTenant & { isAdmin: boolean };

/** A signed-in session with no active organization: the page shows `NoOrganization`. */
export type NoActiveOrganization = { noOrganization: true };

/**
 * The session guard of every console page. Reads the session with the request's headers (a bare
 * `getSession` call answers 500 "Headers is required", #810), redirects to the sign-in page when
 * there is none, and answers `{ noOrganization: true }` when the session has no active
 * organization. With `withRole`, it also looks the user's membership up so the page can decide
 * whether to show admin actions; the routes behind those actions check the role again.
 */
export async function requireConsoleTenant(): Promise<ConsoleTenant | NoActiveOrganization>;
export async function requireConsoleTenant(options: {
  withRole: true;
}): Promise<ConsoleTenantWithRole | NoActiveOrganization>;
export async function requireConsoleTenant(
  options: { withRole?: boolean } = {}
): Promise<ConsoleTenant | ConsoleTenantWithRole | NoActiveOrganization> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/login");

  const tenantId = session.session.activeOrganizationId;
  if (!tenantId) return { noOrganization: true };

  const tenant: ConsoleTenant = { tenantId, userId: session.user.id };
  if (!options.withRole) return tenant;
  return { ...tenant, isAdmin: isAdminRole(await memberRole(db, tenantId, tenant.userId)) };
}

/** Who is signed in and into which organization, as the console's navigation shows it. */
export type ConsoleIdentity = { name: string; email: string; organization: string | null };

/**
 * The signed-in user and their active organization's name, or null without a session (the
 * page's own guard redirects then). Read for the navigation only: never a basis for access.
 */
export async function loadConsoleIdentity(): Promise<ConsoleIdentity | null> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;
  const organizationId = session.session.activeOrganizationId;
  const organization = organizationId ? await organizationName(db, organizationId) : null;
  return { name: session.user.name, email: session.user.email, organization };
}

/** The name of the organization `id`, or null when there is none by that id. */
async function organizationName(db: Executor, id: string): Promise<string | null> {
  const [organization] = await db
    .select({ name: authOrganization.name })
    .from(authOrganization)
    .where(eq(authOrganization.id, id));
  return organization?.name ?? null;
}
