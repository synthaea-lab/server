import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { cleanDatabase } from "../helpers/db";
import { db } from "@/lib/db";
import { authMember, authOrganization, authUser } from "@/lib/db/schema";
import { defaultOrganizationId } from "@/lib/access/default-organization";

async function user() {
  const [created] = await db.insert(authUser).values({ id: randomUUID(), name: "Ada", email: `${randomUUID()}@example.test` }).returning();
  return created;
}

async function organization(name: string) {
  const [created] = await db.insert(authOrganization).values({ id: randomUUID(), name, slug: `${name}-${randomUUID()}` }).returning();
  return created;
}

async function member(userId: string, organizationId: string, createdAt: Date) {
  await db.insert(authMember).values({ id: randomUUID(), userId, organizationId, role: "member", createdAt });
}

describe("defaultOrganizationId (the organization a new session starts in)", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });
  afterAll(async () => {
    await cleanDatabase();
  });

  it("is the user's first membership, so a sign-in does not land on 'No organization selected'", async () => {
    const ada = await user();
    const first = await organization("first");
    const second = await organization("second");
    await member(ada.id, second.id, new Date("2026-11-02T00:00:00Z"));
    await member(ada.id, first.id, new Date("2026-11-01T00:00:00Z"));

    expect(await defaultOrganizationId(db, ada.id)).toBe(first.id);
  });

  it("is null for a user who belongs to no organization", async () => {
    const ada = await user();
    expect(await defaultOrganizationId(db, ada.id)).toBeNull();
  });
});
