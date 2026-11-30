import { and, eq, gte, inArray, sql, type SQL } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { isUndefinedTable } from "@/lib/db/errors";
import { decoyTokens, detections } from "@/lib/db/schema";

/**
 * The queries of the decoy credentials (issue #81): the hashes agents register, and the alarms a
 * presented decoy raises. What they mean is in `lib/ingest/decoy.ts`.
 */

/** The technique a decoy alarm is recorded under: credentials in files. */
export const DECOY_ALARM_TECHNIQUE = "T1552.001";

/** A registered hash and the agent that holds it, as an alarm names it. */
export type DecoyHolder = {
  id: string;
  tokenSha256: string;
  agentId: string;
  agent: { id: string; tenantId: string; hostname: string | null; enrollmentId: string };
};

export type DecoyAlarm = typeof detections.$inferInsert;

/** The hashes `agentId` holds. */
export async function heldDecoyHashes(db: Executor, agentId: string): Promise<string[]> {
  const held = await db.select({ tokenSha256: decoyTokens.tokenSha256 }).from(decoyTokens).where(eq(decoyTokens.agentId, agentId));
  return held.map((token) => token.tokenSha256);
}

/** Adds `hashes` to what `agent` holds; a hash it already holds is left as it is. */
export async function insertDecoyHashes(db: Executor, agent: { id: string; tenantId: string }, hashes: string[]): Promise<void> {
  if (hashes.length === 0) return;
  await db
    .insert(decoyTokens)
    .values(hashes.map((tokenSha256) => ({ tenantId: agent.tenantId, agentId: agent.id, tokenSha256 })))
    .onConflictDoNothing();
}

/** Stamps `hashes` of `agentId` as registered again at `at`. */
export async function renewDecoyHashes(db: Executor, agentId: string, hashes: string[], at: Date): Promise<void> {
  if (hashes.length === 0) return;
  await db
    .update(decoyTokens)
    .set({ lastRegisteredAt: at })
    .where(and(eq(decoyTokens.agentId, agentId), inArray(decoyTokens.tokenSha256, hashes)));
}

/** Up to `limit` agents holding `tokenSha256`, of any tenant. */
export async function findDecoyHolders(db: Executor, tokenSha256: string, limit: number): Promise<DecoyHolder[]> {
  return db.query.decoyTokens.findMany({
    where: eq(decoyTokens.tokenSha256, tokenSha256),
    limit,
    columns: { id: true, tokenSha256: true, agentId: true },
    with: { agent: { columns: { id: true, tenantId: true, hostname: true, enrollmentId: true } } },
  });
}

/** Whether an alarm for `decoyId` from `clientAddress` was recorded for `agentId` at or after `since`. */
export async function hasDecoyAlarmSince(
  db: Executor,
  alarm: { agentId: string; decoyId: string; clientAddress: string },
  since: Date
): Promise<boolean> {
  const [recent] = await db
    .select({ id: detections.id })
    .from(detections)
    .where(
      and(
        eq(detections.agentId, alarm.agentId),
        eq(detections.technique, DECOY_ALARM_TECHNIQUE),
        gte(detections.timestamp, since),
        metaContains({ decoy_id: alarm.decoyId, client_address: alarm.clientAddress })
      )
    )
    .limit(1);
  return recent !== undefined;
}

/**
 * `meta` holds every key of `fields` with the same value: Prisma's JSON path `equals` on each,
 * as a `jsonb @>` the builder has no call for. For string values, containment is equality.
 */
function metaContains(fields: Record<string, string>): SQL {
  return sql`${detections.meta} @> ${JSON.stringify(fields)}::jsonb`;
}

export async function insertDecoyAlarm(db: Executor, alarm: DecoyAlarm): Promise<void> {
  await db.insert(detections).values(alarm);
}

/**
 * Whether the `decoy_tokens` table exists: a read of it succeeds, or fails as a table that is not
 * there. Any other failure (the database is down) is thrown.
 */
export async function decoyTableExists(db: Executor): Promise<boolean> {
  try {
    await db.select({ id: decoyTokens.id }).from(decoyTokens).limit(1);
    return true;
  } catch (error) {
    if (isUndefinedTable(error)) return false;
    throw error;
  }
}
