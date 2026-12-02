import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { cleanDatabase, createTestMember } from "../helpers/db";
import { sessionRequest } from "../helpers/requests";
import { hashEnrollmentToken } from "@/lib/enrollment/tokens";
import { POST as mint } from "@/app/api/enrollment/tokens/route";
import { db } from "@/lib/db";
import { enrollmentTokens } from "@/lib/db/schema";

function mintRequest(caller: { tenantId: string; userId: string }, body: unknown = {}) {
  return sessionRequest("/api/enrollment/tokens", caller.tenantId, { method: "POST", userId: caller.userId, body });
}

describe("POST /api/enrollment/tokens (real database)", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
  });

  it("mints a token for an admin, returns the plaintext once, and stores only its hash", async () => {
    const admin = await createTestMember("admin");

    const res = await mint(mintRequest(admin, { ring: "canary", maxUses: 5, label: "lab onboarding" }));

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.token).toMatch(/^synenr_/);
    const stored = await db.query.enrollmentTokens.findFirst({ where: eq(enrollmentTokens.id, body.id) });
    expect(stored).toMatchObject({ tenantId: admin.tenantId, ring: "canary", maxUses: 5, label: "lab onboarding", createdBy: admin.userId });
    expect(stored!.tokenHash).toBe(hashEnrollmentToken(body.token));
  });

  it("applies the defaults when the body is empty", async () => {
    const admin = await createTestMember("admin");

    const body = await (await mint(mintRequest(admin))).json();

    const stored = await db.query.enrollmentTokens.findFirst({ where: eq(enrollmentTokens.id, body.id) });
    expect(stored).toMatchObject({ ring: "prod", maxUses: 1 });
  });

  it("refuses a plain member with 403 and mints nothing", async () => {
    const member = await createTestMember("member");

    expect((await mint(mintRequest(member))).status).toBe(403);
    expect(await db.query.enrollmentTokens.findMany()).toHaveLength(0);
  });

  it("rejects an out-of-range cap with 400", async () => {
    const admin = await createTestMember("admin");

    expect((await mint(mintRequest(admin, { maxUses: 0 }))).status).toBe(400);
  });
});
