import { eq } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { agentHealth } from "@/lib/db/schema";
import type { StoredLoss } from "@/lib/fleet/health";

/** An agent's latest health beacon (issue #83), as `agent_health` keeps it: one row per agent. */
export type StoredBeacon = Omit<typeof agentHealth.$inferInsert, "agentId" | "tenantId">;

/** What the stored beacon of `agentId` says about loss, or `null` when it has none yet. */
export async function findStoredLoss(db: Executor, agentId: string): Promise<StoredLoss | null> {
  const [stored] = await db
    .select({
      beaconAt: agentHealth.beaconAt,
      spoolDropped: agentHealth.spoolDropped,
      enrichDropped: agentHealth.enrichDropped,
      etwMarksDropped: agentHealth.etwMarksDropped,
      etwCmdlinesLost: agentHealth.etwCmdlinesLost,
      ringDropped: agentHealth.ringDropped,
      lossObservedAt: agentHealth.lossObservedAt,
    })
    .from(agentHealth)
    .where(eq(agentHealth.agentId, agentId));
  return stored ?? null;
}

/** Replaces the agent's stored beacon with `beacon`, or stores its first. */
export async function saveBeacon(db: Executor, agent: { id: string; tenantId: string }, beacon: StoredBeacon): Promise<void> {
  await db
    .insert(agentHealth)
    .values({ agentId: agent.id, tenantId: agent.tenantId, ...beacon })
    .onConflictDoUpdate({ target: agentHealth.agentId, set: beacon });
}
