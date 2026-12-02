import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { recordAudit } from "@/lib/audit";
import type { Db, Executor } from "@/lib/db";
import { enrollmentTokens } from "@/lib/db/schema";

/**
 * Enrollment tokens: the bearer secret an admin mints so a host can enrol itself at the
 * unauthenticated `POST /api/v1/enroll`. The token is the whole credential for that route, so it is
 * stored only as a SHA-256 hash — the plaintext is returned once, at mint, and never again — and it
 * is bounded three ways: it expires, it has a use cap, and it can be revoked. Each successful enrol
 * consumes one use; the consume is a single conditional UPDATE, so two hosts racing on the last use
 * cannot both win.
 *
 * The token is 256 bits of randomness, so a plain hash (no per-token salt) is safe: there is nothing
 * to brute-force, and the hash is the lookup key.
 */

const TOKEN_BYTES = 32;
const TOKEN_PREFIX = "synenr_";

/** What minting a token returns. `token` is the plaintext, shown to the admin once. */
export type MintedToken = {
  id: string;
  /** The plaintext bearer token — present only here, never stored or returned again. */
  token: string;
  expiresAt: Date;
};

export type MintRequest = {
  tenantId: string;
  /** The admin minting the token, named in the audit row. */
  userId: string;
  /** The ring an agent that enrols with this token starts in. */
  ring: string;
  /** How many agents may enrol with this token. */
  maxUses: number;
  /** Seconds from now until the token expires. */
  ttlSeconds: number;
  /** An optional human label, for the admin to tell tokens apart. */
  label?: string;
};

/** A token that was consumed: the tenant and ring an enrolling agent inherits from it. */
export type ConsumedToken = { tenantId: string; ring: string };

/** The presented token does not match a live, unexpired, uncapped, unrevoked token. */
export class EnrollmentTokenRejectedError extends Error {}

/** Hashes a plaintext token the way it is stored and looked up. */
export function hashEnrollmentToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * Mints a token for the tenant and records the mint in the audit log, in one transaction. Returns
 * the plaintext once; only its hash is stored.
 */
export async function mintEnrollmentToken(db: Db, request: MintRequest): Promise<MintedToken> {
  const token = `${TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`;
  const tokenHash = hashEnrollmentToken(token);
  const expiresAt = new Date(Date.now() + request.ttlSeconds * 1000);
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(enrollmentTokens)
      .values({
        tenantId: request.tenantId,
        tokenHash,
        ring: request.ring,
        label: request.label,
        maxUses: request.maxUses,
        expiresAt,
        createdBy: request.userId,
      })
      .returning({ id: enrollmentTokens.id });
    await recordAudit(tx, {
      tenantId: request.tenantId,
      userId: request.userId,
      action: "enrollment.token.mint",
      resource: `enrollment-tokens/${created.id}`,
      details: { ring: request.ring, maxUses: request.maxUses, expiresAt: expiresAt.toISOString(), label: request.label },
    });
    return { id: created.id, token, expiresAt };
  });
}

/**
 * Consumes one use of the token the plaintext names, atomically: a single UPDATE increments
 * `used_count` only while the token is unrevoked, unexpired and under its cap, and returns the row
 * it changed. No matching row — wrong, expired, revoked or exhausted token — is an
 * {@link EnrollmentTokenRejectedError}, with no hint as to which, so a caller cannot probe.
 */
export async function consumeEnrollmentToken(db: Executor, token: string): Promise<ConsumedToken> {
  const tokenHash = hashEnrollmentToken(token);
  const [consumed] = await db
    .update(enrollmentTokens)
    .set({ usedCount: sql`${enrollmentTokens.usedCount} + 1` })
    .where(
      and(
        eq(enrollmentTokens.tokenHash, tokenHash),
        isNull(enrollmentTokens.revokedAt),
        gt(enrollmentTokens.expiresAt, new Date()),
        sql`${enrollmentTokens.usedCount} < ${enrollmentTokens.maxUses}`,
      ),
    )
    .returning({ tenantId: enrollmentTokens.tenantId, ring: enrollmentTokens.ring });
  if (consumed === undefined) {
    throw new EnrollmentTokenRejectedError("the enrollment token is unknown, expired, revoked or exhausted");
  }
  return consumed;
}
