import { randomUUID } from "crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { authMember, authOrganization, authUser, tenants } from "@/lib/db/schema";
import { provisionTenant } from "@/lib/access/tenant-provisioning";
import { cleanDatabase, createTestTenant } from "../helpers/db";

// #821: a Tenant with no matching Organization/Member is exactly the state "set
// active_organization_id by hand" used to leave behind. These assert the pair (and the
// owner) actually exists, against a real database — `console-auth.test.ts` separately
// proves better-auth's own API accepts the result.

const organization = (id: string) => db.query.authOrganization.findFirst({ where: eq(authOrganization.id, id) });

describe("tenant provisioning (real database)", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });

  it("creates a tenant and an organization sharing one id", async () => {
    const tenant = await provisionTenant(db, "Acme");

    const org = await organization(tenant.id);
    expect(org).toBeDefined();
    expect(org?.name).toBe("Acme");
  });

  it("adds the given owner as a member of the organization", async () => {
    const [user] = await db
      .insert(authUser)
      .values({ id: randomUUID(), email: "owner@example.com", name: "Owner", emailVerified: true })
      .returning();

    const tenant = await provisionTenant(db, "Acme", { userId: user.id });

    const member = await db.query.authMember.findFirst({ where: eq(authMember.organizationId, tenant.id) });
    expect(member?.userId).toBe(user.id);
    expect(member?.role).toBe("owner");
  });

  it("creates no member when no owner is given", async () => {
    const tenant = await provisionTenant(db, "Acme");

    const members = await db.query.authMember.findMany({ where: eq(authMember.organizationId, tenant.id) });
    expect(members).toHaveLength(0);
  });

  it("gives two tenants of the same name distinct organization slugs", async () => {
    const first = await provisionTenant(db, "Acme");
    const second = await provisionTenant(db, "Acme");

    const [firstOrg, secondOrg] = await Promise.all([
      organization(first.id),
      organization(second.id),
    ]);
    expect(firstOrg).toBeDefined();
    expect(secondOrg).toBeDefined();
    expect(firstOrg?.slug).not.toBe(secondOrg?.slug);
  });

  it("createTestTenant (the test helper) goes through the same pairing", async () => {
    const tenant = await createTestTenant("Helper Tenant");

    expect(await organization(tenant.id)).toBeDefined();
  });

  it("rolls back the tenant and organization when the member write fails (review of #829)", async () => {
    // A non-existent owner userId fails the Member→User foreign key. Without the
    // $transaction wrapping all three writes, this would leave a Tenant and an
    // Organization behind with no member able to make it their active session —
    // exactly the orphaned state #821 exists to stop happening by hand.
    await expect(
      provisionTenant(db, "Acme", { userId: randomUUID() })
    ).rejects.toThrow();

    expect(await db.$count(tenants)).toBe(0);
    expect(await db.$count(authOrganization)).toBe(0);
  });
});
