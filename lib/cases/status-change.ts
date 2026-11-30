import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import type { Db, Tx } from "@/lib/db";
import { cases, fleetCases } from "@/lib/db/schema";
import { CASE_STATUSES, type CaseStatus } from "@/lib/hunt/search";

/**
 * An analyst's verdict on a case: investigating, resolved, false positive, or open again. The
 * change and its audit row commit together, and the row keeps the status it replaced, so the
 * history of a case's verdicts is the audit log's. Scoped to the tenant: another tenant's case is
 * "not found". Server only.
 */

export const CaseStatusChangeSchema = z.object({ status: z.enum(CASE_STATUSES) }).strict();

export type CaseKind = "case" | "fleet_case";

export type StatusChange = { tenantId: string; userId: string; kind: CaseKind; id: string; status: CaseStatus };

export type StatusChangeOutcome = { found: false } | { found: true; from: string; to: CaseStatus; changed: boolean };

const RESOURCE: Record<CaseKind, string> = { case: "cases", fleet_case: "fleet-cases" };

/** The table each kind of case is stored in: both carry `id`, `tenantId` and `status`. */
const TABLE = { case: cases, fleet_case: fleetCases } as const;

export async function changeCaseStatus(db: Db, change: StatusChange): Promise<StatusChangeOutcome> {
  return db.transaction(async (tx) => {
    const current = await currentStatus(tx, change);
    if (current === null) return { found: false };
    // Setting the status a case already has changes nothing and writes no audit row.
    if (current === change.status) return { found: true, from: current, to: change.status, changed: false };
    // A fleet case merged into another between the read and this write is gone: not found, as a
    // read after the merge would have said.
    if (!(await writeStatus(tx, change))) return { found: false };
    await recordAudit(tx, {
      tenantId: change.tenantId,
      userId: change.userId,
      action: "case.status.change",
      resource: `${RESOURCE[change.kind]}/${change.id}`,
      details: { from: current, to: change.status },
    });
    return { found: true, from: current, to: change.status, changed: true };
  });
}

/** The case's status, or null when the tenant has no such case. */
async function currentStatus(tx: Tx, { kind, id, tenantId }: StatusChange): Promise<string | null> {
  const table = TABLE[kind];
  const [row] = await tx
    .select({ status: table.status })
    .from(table)
    .where(and(eq(table.id, id), eq(table.tenantId, tenantId)));
  return row?.status ?? null;
}

/** Sets the new status; false when the case was no longer there to update. */
async function writeStatus(tx: Tx, { kind, id, status }: StatusChange): Promise<boolean> {
  const table = TABLE[kind];
  const updated = await tx.update(table).set({ status }).where(eq(table.id, id)).returning({ id: table.id });
  return updated.length > 0;
}
