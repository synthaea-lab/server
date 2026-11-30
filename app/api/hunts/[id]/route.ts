import { dropHuntFromChannels } from "@/lib/notify/outbox";
import { NextRequest, NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { hunts } from "@/lib/db/schema";
import { requireTenantMember } from "@/lib/access/admin-auth";
import { HuntValidationError } from "@/lib/hunt/hunt";
import { findRunHistory } from "@/lib/hunt/runs";
import { findTenantHunt, type Hunt } from "@/lib/hunt/store";
import { parseHuntInput, parseSavedHuntQuery, sameQuery, type HuntInput, type SavedQuery } from "@/lib/hunt/input";
import { parseLimit } from "@/lib/http/query";

type Params = { params: { id: string } };

/**
 * Whether `next` replaces what is stored. A stored query that no longer parses (the case
 * the saved-hunts design anticipates: a hunt kept from an older query version) counts as
 * different, so a PATCH carrying a valid query repairs the hunt instead of failing on it.
 */
function queryDiffers(next: SavedQuery, stored: unknown): boolean {
  try {
    return !sameQuery(next, parseSavedHuntQuery(stored));
  } catch (error) {
    if (error instanceof HuntValidationError) return true;
    throw error;
  }
}

/**
 * The columns a PATCH writes: only the fields it names, and a new version when the query changed.
 * The version is incremented in the statement (`version + 1`, a `sql` fragment: the query builder
 * has no increment), as Prisma's `increment` did.
 */
function huntChanges(input: HuntInput, storedQuery: unknown) {
  const queryChanged = input.query !== undefined && queryDiffers(input.query, storedQuery);
  return {
    ...(input.name !== undefined && { name: input.name }),
    ...(input.description !== undefined && { description: input.description }),
    ...(input.scheduleMinutes !== undefined && { scheduleMinutes: input.scheduleMinutes }),
    ...(input.active !== undefined && { active: input.active }),
    ...(queryChanged && { query: input.query, version: sql<number>`${hunts.version} + 1` }),
  };
}

/**
 * Writes `changes` to the hunt and returns it as it now is. A PATCH that changes nothing writes
 * nothing, as Prisma's update with no data did: the hunt keeps its `updatedAt`.
 */
async function saveHuntChanges(hunt: Hunt, changes: ReturnType<typeof huntChanges>): Promise<Hunt> {
  if (Object.keys(changes).length === 0) return hunt;
  const [updated] = await db.update(hunts).set(changes).where(eq(hunts.id, hunt.id)).returning();
  if (!updated) throw new Error(`hunt ${hunt.id} was deleted while it was being changed`);
  return updated;
}

/**
 * GET /api/hunts/[id] — the hunt and its run history (newest first, `?limit=`, default 20).
 * PATCH — change name, description, query, schedule or active. A change to `query`
 *   bumps `version`; past runs keep the version and query they ran.
 * DELETE — the hunt and its history.
 *
 * Every lookup is `{ id, tenantId }`: another tenant's hunt is a 404, not a 403.
 */
export async function GET(req: NextRequest, { params }: Params) {
  try {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { tenantId } = authed;
    const hunt = await findTenantHunt(db, tenantId, params.id);
    if (!hunt) return NextResponse.json({ error: "Hunt not found" }, { status: 404 });
    // A run's event sample is up to 50 rows (about 100 KB): the history lists runs, not what each saw.
    const runs = await findRunHistory(db, tenantId, hunt.id, parseLimit(new URL(req.url).searchParams, { fallback: 20, max: 100 }));
    return NextResponse.json({ hunt, runs });
  } catch (error) {
    console.error("Hunt get error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: Params) {
  try {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { tenantId } = authed;
    const input = parseHuntInput(await req.json().catch(() => null), true);
    const hunt = await findTenantHunt(db, tenantId, params.id);
    if (!hunt) return NextResponse.json({ error: "Hunt not found" }, { status: 404 });

    return NextResponse.json({ hunt: await saveHuntChanges(hunt, huntChanges(input, hunt.query)) });
  } catch (error) {
    if (error instanceof HuntValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Hunt update error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: Params) {
  try {
    const authed = requireTenantMember(req);
    if ("response" in authed) return authed.response;
    const { tenantId } = authed;
    const deleted = await db.delete(hunts).where(and(eq(hunts.id, params.id), eq(hunts.tenantId, tenantId)));
    if (deleted.rowCount === 0) return NextResponse.json({ error: "Hunt not found" }, { status: 404 });
    // The hunt leaves the lists of the notification channels that held it. The hunt is
    // already gone, so a failure here is logged and does not turn the delete into an error.
    await dropHuntFromChannels(db, tenantId, params.id).catch((e) => console.error("Hunt channel cleanup failed:", e));
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error("Hunt delete error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
