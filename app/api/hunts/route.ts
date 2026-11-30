import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { huntRuns, hunts } from "@/lib/db/schema";
import { requireTenantMember } from "@/lib/access/admin-auth";
import { HuntValidationError } from "@/lib/hunt/hunt";
import { parseHuntInput } from "@/lib/hunt/input";

/** Hunts a tenant may have; a bound on rows and on what the cron has to run. */
const MAX_HUNTS_PER_TENANT = 200;

/**
 * GET /api/hunts — the tenant's hunts, newest first, each with its latest run.
 * POST /api/hunts — create one: { name, description?, query, scheduleMinutes? }.
 */
export async function GET(req: NextRequest) {
  try {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { tenantId } = authed;
    const found = await db.query.hunts.findMany({
      where: eq(hunts.tenantId, tenantId),
      orderBy: desc(hunts.createdAt),
      with: { huntRuns: { orderBy: desc(huntRuns.startedAt), limit: 1 } },
    });
    return NextResponse.json({
      hunts: found.map(({ huntRuns: runs, ...hunt }) => ({ ...hunt, lastRun: runs[0] ?? null })),
    });
  } catch (error) {
    console.error("Hunt list error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { tenantId, userId: ownerId } = authed;
    const input = parseHuntInput(await req.json().catch(() => null), false);

    if ((await db.$count(hunts, eq(hunts.tenantId, tenantId))) >= MAX_HUNTS_PER_TENANT) {
      return NextResponse.json({ error: `A tenant may have at most ${MAX_HUNTS_PER_TENANT} hunts` }, { status: 409 });
    }
    const [hunt] = await db
      .insert(hunts)
      .values({
        tenantId,
        ownerId,
        name: input.name as string,
        description: input.description ?? null,
        query: input.query,
        scheduleMinutes: input.scheduleMinutes ?? null,
        active: input.active ?? true,
      })
      .returning();
    return NextResponse.json({ hunt }, { status: 201 });
  } catch (error) {
    if (error instanceof HuntValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Hunt create error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
