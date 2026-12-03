import { desc, eq } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { agents, cases, detections, fleetCases } from "@/lib/db/schema";
import { lastContact } from "@/lib/fleet/health";
import { byLastContact } from "@/lib/fleet/silence";

/**
 * A tenant's pulse: one string that changes whenever something a console page shows changes (a
 * detection arrived, a case or a fleet case changed, a host sent a beacon). The live pages poll it
 * and re-render only when it moved, so a quiet console costs one small query per poll. Server only.
 */
export async function tenantPulse(db: Executor, tenantId: string): Promise<string> {
  const [detection, case_, fleetCase, agent] = await Promise.all([
    latestChange(db, detections, tenantId),
    latestChange(db, cases, tenantId),
    latestChange(db, fleetCases, tenantId),
    latestBeacon(db, tenantId),
  ]);
  return [detection, case_, fleetCase, agent].map((mark) => mark && `${mark.id}@${mark.at.getTime()}`).join("|");
}

type Mark = { id: string; at: Date };

/** The tenant's row of `table` updated last, or undefined when it has none. */
async function latestChange(db: Executor, table: typeof detections | typeof cases | typeof fleetCases, tenantId: string): Promise<Mark | undefined> {
  const [row] = await db
    .select({ id: table.id, at: table.updatedAt })
    .from(table)
    .where(eq(table.tenantId, tenantId))
    .orderBy(desc(table.updatedAt))
    .limit(1);
  return row;
}

/** The tenant's host heard from or enrolled last, or undefined when it has none. */
async function latestBeacon(db: Executor, tenantId: string): Promise<Mark | undefined> {
  const [row] = await db
    .select({ id: agents.id, lastSeen: agents.lastSeen, createdAt: agents.createdAt })
    .from(agents)
    .where(eq(agents.tenantId, tenantId))
    .orderBy(byLastContact)
    .limit(1);
  return row && { id: row.id, at: lastContact(row) };
}
