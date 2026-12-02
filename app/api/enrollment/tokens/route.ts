import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireTenantAdmin } from "@/lib/access/admin-auth";
import { readJsonBody } from "@/lib/http/json-body";
import { mintEnrollmentToken } from "@/lib/enrollment/tokens";

const DEFAULT_RING = "prod";
const DEFAULT_MAX_USES = 1;
const DEFAULT_TTL_SECONDS = 60 * 60 * 24; // 24 hours
const MAX_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

const MintSchema = z.object({
  /** The ring an agent that enrols with this token starts in; defaults to `prod`. */
  ring: z.string().min(1).max(64).optional(),
  /** How many agents may enrol with this token; defaults to one. */
  maxUses: z.number().int().min(1).max(10000).optional(),
  /** Seconds until the token expires; defaults to a day, capped at thirty. */
  ttlSeconds: z.number().int().min(60).max(MAX_TTL_SECONDS).optional(),
  /** An optional human label, to tell tokens apart. */
  label: z.string().max(200).optional(),
});

/**
 * POST /api/enrollment/tokens
 * Mints an enrollment token for the caller's tenant (admin-only, tenant-scoped): the bearer secret a
 * host presents at `POST /api/v1/enroll`. The plaintext token is returned once, here — only its hash
 * is stored — so the admin must copy it now. The token is bounded three ways: a use cap, an expiry,
 * and later revocation.
 *
 * Authentication: better-auth session, `owner` or `admin` of the tenant — minting a credential that
 * lets a host join the fleet is a fleet change, like `POST /api/enrollment`.
 * Response: 201 with the token id, the plaintext token, and when it expires.
 */
export async function POST(req: NextRequest) {
  try {
    const authed = await requireTenantAdmin(req);
    if ("response" in authed) return authed.response;
    const { tenantId, userId } = authed;

    const read = await readJsonBody(req);
    if ("response" in read) return read.response;
    const params = MintSchema.parse(read.body);

    const minted = await mintEnrollmentToken(db, {
      tenantId,
      userId,
      ring: params.ring ?? DEFAULT_RING,
      maxUses: params.maxUses ?? DEFAULT_MAX_USES,
      ttlSeconds: params.ttlSeconds ?? DEFAULT_TTL_SECONDS,
      label: params.label,
    });

    return NextResponse.json(
      { id: minted.id, token: minted.token, expiresAt: minted.expiresAt.toISOString() },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid payload", details: error.errors }, { status: 400 });
    }
    console.error("Enrollment token mint error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
