import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { organization } from "better-auth/plugins";
import { db } from "@/lib/db";
import {
  authAccount,
  authInvitation,
  authMember,
  authOrganization,
  authSession,
  authUser,
  authVerification,
} from "@/lib/db/schema";
import { authTrustedOrigins } from "@/lib/env";
import { defaultOrganizationId } from "@/lib/access/default-organization";

/**
 * better-auth's models, by the names it asks its adapter for, mapped to our `auth_*` tables. The
 * tables' TypeScript keys are better-auth's own field names (`emailVerified`,
 * `activeOrganizationId`, …), so no field needs mapping; only the model names differ.
 */
const authTables = {
  user: authUser,
  session: authSession,
  account: authAccount,
  verification: authVerification,
  organization: authOrganization,
  member: authMember,
  invitation: authInvitation,
};

export const auth = betterAuth({
  // The Drizzle client the rest of the server uses. A bare `{ provider, url }` is not a shape
  // better-auth accepts: it left the adapter uninitialized and every sign-in failed (#810).
  database: drizzleAdapter(db, { provider: "pg", schema: authTables }),
  emailAndPassword: {
    enabled: true,
  },
  plugins: [
    organization({
      // Organization = Tenant
      allowUserToCreateOrganization: false, // Admin-only tenant creation
      // An Organization pairs 1:1 with a Tenant by shared id (#821); better-auth's own
      // delete API has no notion of that pairing and would remove the Organization/Member
      // rows while leaving the Tenant and all its data orphaned, reachable by no one
      // (review of #829). Nothing in this product needs organization deletion as a
      // feature, so it is disabled outright rather than hooked.
      disableOrganizationDeletion: true,
    }),
  ],
  databaseHooks: {
    session: {
      create: {
        // A session starts in the user's organization (see `defaultOrganizationId`); a session
        // that already names one (a plugin set it) keeps it.
        before: async (session) => ({
          data: { ...session, activeOrganizationId: session.activeOrganizationId ?? (await defaultOrganizationId(db, session.userId)) },
        }),
      },
    },
  },
  // `AUTH_TRUSTED_ORIGINS` sets them; unset, the two localhost origins of a development console.
  trustedOrigins: authTrustedOrigins(process.env),
});

export type Session = typeof auth.$Infer.Session;
