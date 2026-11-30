import { eq } from "drizzle-orm";
import { recordAudit } from "@/lib/audit";
import type { Db, Executor } from "@/lib/db";
import { agents } from "@/lib/db/schema";

/** An enrolled agent, as the enrollment and the agent routes that read its certificate know it. */
export type EnrolledAgent = { id: string; tenantId: string; ring: string };

export type Enrollment = {
  tenantId: string;
  /** The admin enrolling the agent, named in the audit row. */
  userId: string;
  enrollmentId: string;
  hostname?: string;
  version?: string;
};

/** The agent enrolled under `enrollmentId`, of any tenant (the id is unique across them), or `null`. */
export async function findEnrolledAgent(db: Executor, enrollmentId: string): Promise<EnrolledAgent | null> {
  const [agent] = await db
    .select({ id: agents.id, tenantId: agents.tenantId, ring: agents.ring })
    .from(agents)
    .where(eq(agents.enrollmentId, enrollmentId));
  return agent ?? null;
}

/**
 * Adds an agent to the tenant's fleet, in the ring new agents start in. The agent and its audit
 * row commit together: an enrollment never lands without its entry.
 */
export async function enrollAgent(db: Db, enrollment: Enrollment): Promise<{ id: string; ring: string }> {
  const { tenantId, userId, enrollmentId, hostname, version } = enrollment;
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(agents)
      .values({ tenantId, enrollmentId, hostname, version, lastSeen: new Date() })
      .returning({ id: agents.id, ring: agents.ring });
    await recordAudit(tx, {
      tenantId,
      userId,
      action: "enrollment.create",
      resource: `agents/${created.id}`,
      details: { enrollmentId, hostname, version },
    });
    return created;
  });
}
