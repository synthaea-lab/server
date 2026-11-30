import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { authAccount, authSession, authUser } from "@/lib/db/schema";
import { cleanDatabase, createTestTenant, prisma } from "../helpers/db";

// better-auth runs on the Drizzle adapter (lib/auth.ts). Each step here goes through
// better-auth's own API against the real database, so a model or field better-auth asks for that
// the schema mapping does not give fails here, not at a user's first sign-in.

const PASSWORD = "drizzle-adapter-password-1";

/** The cookies a response sets, as the `Cookie` header a browser would send back. */
function cookieHeader(headers: Headers): string {
  return (headers.get("set-cookie") ?? "")
    .split(/,(?=\s*[\w.-]+=)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

async function signUp(email: string): Promise<string> {
  const { response } = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: "Adapter Test" },
    returnHeaders: true,
  });
  return response.user.id;
}

async function signIn(email: string): Promise<Headers> {
  const { headers } = await auth.api.signInEmail({ body: { email, password: PASSWORD }, returnHeaders: true });
  return new Headers({ cookie: cookieHeader(headers) });
}

describe("better-auth on the Drizzle adapter (real database)", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });
  afterAll(async () => {
    await cleanDatabase();
    await prisma.$disconnect();
  });

  it("stores a sign-up as a user and a credential account in the auth tables", async () => {
    const userId = await signUp("adapter-sign-up@example.com");

    const [user] = await db.select().from(authUser).where(eq(authUser.id, userId));
    expect(user).toMatchObject({ email: "adapter-sign-up@example.com", emailVerified: false });
    const [account] = await db.select().from(authAccount).where(eq(authAccount.userId, userId));
    expect(account).toMatchObject({ providerId: "credential", accountId: userId });
    expect(account.password).toEqual(expect.any(String));
  });

  it("starts a signed-in session in the user's organization", async () => {
    const userId = await signUp("adapter-member@example.com");
    const tenant = await createTestTenant(undefined, { userId });

    const cookie = await signIn("adapter-member@example.com");

    const session = await auth.api.getSession({ headers: cookie });
    expect(session?.user.id).toBe(userId);
    expect(session?.session.activeOrganizationId).toBe(tenant.id);
  });

  it("stores the session's active organization in its row, beside the sign-up's session without one", async () => {
    const userId = await signUp("adapter-stored@example.com");
    const tenant = await createTestTenant(undefined, { userId });

    await signIn("adapter-stored@example.com");

    const stored = await db
      .select({ activeOrganizationId: authSession.activeOrganizationId })
      .from(authSession)
      .where(eq(authSession.userId, userId))
      .orderBy(asc(authSession.createdAt));
    expect(stored).toEqual([{ activeOrganizationId: null }, { activeOrganizationId: tenant.id }]);
  });

  it("sets another organization of the user active, and reads the membership in it", async () => {
    const userId = await signUp("adapter-two-orgs@example.com");
    const first = await createTestTenant(undefined, { userId });
    const second = await createTestTenant(undefined, { userId, role: "admin" });
    const cookie = await signIn("adapter-two-orgs@example.com");

    await auth.api.setActiveOrganization({ headers: cookie, body: { organizationId: second.id } });

    const session = await auth.api.getSession({ headers: cookie });
    expect(session?.session.activeOrganizationId).toBe(second.id);
    expect(second.id).not.toBe(first.id);
    const member = await auth.api.getActiveMember({ headers: cookie });
    expect(member).toMatchObject({ userId, organizationId: second.id, role: "admin" });
  });

  it("refuses to set active an organization the user is not a member of", async () => {
    await signUp("adapter-outsider@example.com");
    const someoneElses = await createTestTenant();
    const cookie = await signIn("adapter-outsider@example.com");

    await expect(
      auth.api.setActiveOrganization({ headers: cookie, body: { organizationId: someoneElses.id } })
    ).rejects.toThrow();
  });
});
