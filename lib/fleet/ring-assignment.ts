import { and, eq } from "drizzle-orm";
import type { Db, Tx } from "@/lib/db";
import { agents } from "@/lib/db/schema";
import { recordAudit } from "@/lib/audit";
import type { Ring } from "@/lib/content/rings";

type Agent = typeof agents.$inferSelect;

export type RingAssignment = { tenantId: string; userId: string; agentId: string; ring: Ring };

export type RingAssignmentOutcome =
  | { outcome: "assigned"; agent: Agent; previousRing: string }
  | { outcome: "notFound" };

/**
 * Moves one of the tenant's agents to `ring` and audits the move, in one transaction: the move
 * never lands without its audit row. Another tenant's agent is `notFound`, as an unknown id is.
 */
export function assignAgentRing(db: Db, assignment: RingAssignment): Promise<RingAssignmentOutcome> {
  return db.transaction((tx) => moveAgent(tx, assignment));
}

async function moveAgent(tx: Tx, assignment: RingAssignment): Promise<RingAssignmentOutcome> {
  const { tenantId, userId, agentId, ring } = assignment;
  const [agent] = await tx
    .select()
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.tenantId, tenantId)))
    .limit(1);
  if (!agent) return { outcome: "notFound" };

  const [updated] = await tx.update(agents).set({ ring }).where(eq(agents.id, agentId)).returning();
  if (!updated) throw new Error(`agent ${agentId} was deleted while its ring was being changed`);
  await recordAudit(tx, {
    tenantId,
    userId,
    action: "agent.ring.assignment",
    resource: `agents/${agentId}`,
    details: {
      agentId,
      enrollmentId: agent.enrollmentId,
      hostname: agent.hostname,
      previousRing: agent.ring,
      newRing: ring,
    },
  });
  return { outcome: "assigned", agent: updated, previousRing: agent.ring };
}
