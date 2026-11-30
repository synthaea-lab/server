import { and, eq } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { detections } from "@/lib/db/schema";

/** The queries of `lib/ingest/detection-store.ts`: what it writes and reads back of a detection. */

export type DetectionRow = typeof detections.$inferInsert;

/** Inserts one detection. A retry key already stored for its agent fails it as a unique violation. */
export async function insertDetection(db: Executor, row: DetectionRow): Promise<void> {
  await db.insert(detections).values(row);
}

/** The detection `agentId` stored under the retry key `ingestId`, or `null`. */
export async function findKeyedDetection(
  db: Executor,
  agentId: string,
  ingestId: string
): Promise<{ ingestPayloadHash: string | null } | null> {
  const [keyed] = await db
    .select({ ingestPayloadHash: detections.ingestPayloadHash })
    .from(detections)
    .where(and(eq(detections.agentId, agentId), eq(detections.ingestId, ingestId)));
  return keyed ?? null;
}
