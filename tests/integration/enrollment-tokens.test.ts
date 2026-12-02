import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import { cleanDatabase, createTestMember } from "../helpers/db";
import {
  mintEnrollmentToken,
  consumeEnrollmentToken,
  hashEnrollmentToken,
  EnrollmentTokenRejectedError,
} from "@/lib/enrollment/tokens";
import { db } from "@/lib/db";
import { enrollmentTokens, auditLogs } from "@/lib/db/schema";

function mintRequest(caller: { tenantId: string; userId: string }, overrides: Record<string, unknown> = {}) {
  return { tenantId: caller.tenantId, userId: caller.userId, ring: "prod", maxUses: 1, ttlSeconds: 3600, ...overrides };
}

async function storedToken(id: string) {
  const token = await db.query.enrollmentTokens.findFirst({ where: eq(enrollmentTokens.id, id) });
  if (!token) throw new Error(`no enrollment token ${id}`);
  return token;
}

describe("enrollment tokens (real database)", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
  });

  it("mints a token, stores only its hash, and audits the mint", async () => {
    const admin = await createTestMember("admin");

    const minted = await mintEnrollmentToken(db, mintRequest(admin, { ring: "canary", maxUses: 5, label: "lab" }));

    expect(minted.token).toMatch(/^synenr_/);
    const stored = await storedToken(minted.id);
    expect(stored.tokenHash).toBe(hashEnrollmentToken(minted.token));
    expect(stored.tokenHash).not.toContain(minted.token);
    expect(stored).toMatchObject({ tenantId: admin.tenantId, ring: "canary", maxUses: 5, usedCount: 0, createdBy: admin.userId });

    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.tenantId, admin.tenantId), eq(auditLogs.action, "enrollment.token.mint")));
    expect(audit.resource).toBe(`enrollment-tokens/${minted.id}`);
  });

  it("consumes one use per enrol, returns the tenant and ring, and rejects once the cap is spent", async () => {
    const admin = await createTestMember("admin");
    const minted = await mintEnrollmentToken(db, mintRequest(admin, { ring: "canary", maxUses: 2 }));

    expect(await consumeEnrollmentToken(db, minted.token)).toEqual({ tenantId: admin.tenantId, ring: "canary" });
    await consumeEnrollmentToken(db, minted.token);
    expect((await storedToken(minted.id)).usedCount).toBe(2);

    await expect(consumeEnrollmentToken(db, minted.token)).rejects.toBeInstanceOf(EnrollmentTokenRejectedError);
  });

  it("rejects an expired token", async () => {
    const admin = await createTestMember("admin");
    const minted = await mintEnrollmentToken(db, mintRequest(admin));
    await db.update(enrollmentTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(enrollmentTokens.id, minted.id));

    await expect(consumeEnrollmentToken(db, minted.token)).rejects.toBeInstanceOf(EnrollmentTokenRejectedError);
  });

  it("rejects a revoked token", async () => {
    const admin = await createTestMember("admin");
    const minted = await mintEnrollmentToken(db, mintRequest(admin));
    await db.update(enrollmentTokens).set({ revokedAt: new Date() }).where(eq(enrollmentTokens.id, minted.id));

    await expect(consumeEnrollmentToken(db, minted.token)).rejects.toBeInstanceOf(EnrollmentTokenRejectedError);
  });

  it("rejects an unknown token", async () => {
    await expect(consumeEnrollmentToken(db, "synenr_not-a-real-token")).rejects.toBeInstanceOf(EnrollmentTokenRejectedError);
  });

  it("lets only one of two hosts racing on the last use win", async () => {
    const admin = await createTestMember("admin");
    const minted = await mintEnrollmentToken(db, mintRequest(admin, { maxUses: 1 }));

    const outcomes = await Promise.allSettled([
      consumeEnrollmentToken(db, minted.token),
      consumeEnrollmentToken(db, minted.token),
    ]);

    const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
    const rejected = outcomes.filter((o) => o.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(EnrollmentTokenRejectedError);
    expect((await storedToken(minted.id)).usedCount).toBe(1);
  });
});
