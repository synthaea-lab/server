import { and, eq } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { hunts } from "@/lib/db/schema";

/** A row of `hunts`. */
export type Hunt = typeof hunts.$inferSelect;

/**
 * The tenant's hunt `huntId`; none when it is another tenant's or does not exist. Every lookup of
 * a hunt by id goes through here, so another tenant's hunt is a 404, never its contents.
 */
export async function findTenantHunt(db: Executor, tenantId: string, huntId: string): Promise<Hunt | undefined> {
  const [hunt] = await db
    .select()
    .from(hunts)
    .where(and(eq(hunts.id, huntId), eq(hunts.tenantId, tenantId)))
    .limit(1);
  return hunt;
}
