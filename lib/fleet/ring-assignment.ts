import type { Agent, Prisma, PrismaClient } from "@prisma/client";
import { recordAudit } from "@/lib/audit";
import type { Ring } from "@/lib/content/rings";

export type RingAssignment = { tenantId: string; userId: string; agentId: string; ring: Ring };

export type RingAssignmentOutcome =
  | { outcome: "assigned"; agent: Agent; previousRing: string }
  | { outcome: "notFound" };

/**
 * Moves one of the tenant's agents to `ring` and audits the move, in one transaction: the move
 * never lands without its audit row. Another tenant's agent is `notFound`, as an unknown id is.
 */
export function assignAgentRing(db: PrismaClient, assignment: RingAssignment): Promise<RingAssignmentOutcome> {
  return db.$transaction((tx) => moveAgent(tx, assignment));
}

async function moveAgent(tx: Prisma.TransactionClient, assignment: RingAssignment): Promise<RingAssignmentOutcome> {
  const { tenantId, userId, agentId, ring } = assignment;
  const agent = await tx.agent.findFirst({ where: { id: agentId, tenantId } });
  if (!agent) return { outcome: "notFound" };

  const updated = await tx.agent.update({ where: { id: agentId }, data: { ring } });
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
