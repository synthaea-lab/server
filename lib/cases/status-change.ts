import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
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

export async function changeCaseStatus(prisma: PrismaClient, change: StatusChange): Promise<StatusChangeOutcome> {
  return prisma.$transaction(async (tx) => {
    const where = { id: change.id, tenantId: change.tenantId };
    const current =
      change.kind === "case"
        ? await tx.case.findFirst({ where, select: { status: true } })
        : await tx.fleetCase.findFirst({ where, select: { status: true } });
    if (!current) return { found: false };
    // Setting the status a case already has changes nothing and writes no audit row.
    if (current.status === change.status) return { found: true, from: current.status, to: change.status, changed: false };
    const data = { status: change.status };
    if (change.kind === "case") await tx.case.update({ where: { id: change.id }, data });
    else await tx.fleetCase.update({ where: { id: change.id }, data });
    await recordAudit(tx, {
      tenantId: change.tenantId,
      userId: change.userId,
      action: "case.status.change",
      resource: `${RESOURCE[change.kind]}/${change.id}`,
      details: { from: current.status, to: change.status },
    });
    return { found: true, from: current.status, to: change.status, changed: true };
  });
}
