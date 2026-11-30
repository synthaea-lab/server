import { count, inArray } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { detections } from "@/lib/db/schema";

/** The column that ties a detection to what holds it: its host case, or its fleet case. */
export type DetectionHolder = typeof detections.caseId | typeof detections.fleetCaseId;

/** How many detections each of `holderIds` holds, in one grouped query; an id holding none is absent. */
export async function countDetectionsHeld(db: Executor, holder: DetectionHolder, holderIds: string[]): Promise<Map<string, number>> {
  if (holderIds.length === 0) return new Map();
  const rows = await db
    .select({ holderId: holder, detections: count() })
    .from(detections)
    .where(inArray(holder, holderIds))
    .groupBy(holder);
  return new Map(rows.flatMap((row) => (row.holderId === null ? [] : [[row.holderId, row.detections] as const])));
}
