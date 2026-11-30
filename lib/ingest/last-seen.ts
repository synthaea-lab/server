import { eq } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { agents } from "@/lib/db/schema";

/** No agent has the id any more: it was deleted after the request authenticated it. */
export class AgentGoneError extends Error {
  constructor(agentId: string) {
    super(`agent ${agentId} no longer exists`);
    this.name = new.target.name;
  }
}

export type SeenAgent = { id: string; tenantId: string; ring: string; lastSeen: Date };

/**
 * Stamps the agent's `lastSeen` with `at` and answers the agent as stored. Throws
 * `AgentGoneError` when no agent has `agentId`, as Prisma's update did: the ingest routes
 * answer that with a 500 (or log it, where liveness is best effort).
 */
export async function markAgentSeen(db: Executor, agentId: string, at: Date = new Date()): Promise<SeenAgent> {
  const [seen] = await db
    .update(agents)
    .set({ lastSeen: at })
    .where(eq(agents.id, agentId))
    .returning({ id: agents.id, tenantId: agents.tenantId, ring: agents.ring, lastSeen: agents.lastSeen });
  if (!seen) throw new AgentGoneError(agentId);
  return seen;
}
