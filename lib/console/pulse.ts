import type { PrismaClient } from "@prisma/client";

/**
 * A tenant's pulse: one string that changes whenever something a console page shows changes (a
 * detection arrived, a case or a fleet case changed, a host sent a beacon). The live pages poll it
 * and re-render only when it moved, so a quiet console costs one small query per poll. Server only.
 */
export async function tenantPulse(db: Pick<PrismaClient, "detection" | "case" | "fleetCase" | "agent">, tenantId: string): Promise<string> {
  const [detection, case_, fleetCase, agent] = await Promise.all([
    db.detection.findFirst({ where: { tenantId }, orderBy: { updatedAt: "desc" }, select: { id: true, updatedAt: true } }),
    db.case.findFirst({ where: { tenantId }, orderBy: { updatedAt: "desc" }, select: { id: true, updatedAt: true } }),
    db.fleetCase.findFirst({ where: { tenantId }, orderBy: { updatedAt: "desc" }, select: { id: true, updatedAt: true } }),
    db.agent.findFirst({ where: { tenantId }, orderBy: { lastSeen: "desc" }, select: { id: true, lastSeen: true } }),
  ]);
  return [
    detection && `${detection.id}@${detection.updatedAt.getTime()}`,
    case_ && `${case_.id}@${case_.updatedAt.getTime()}`,
    fleetCase && `${fleetCase.id}@${fleetCase.updatedAt.getTime()}`,
    agent && `${agent.id}@${agent.lastSeen.getTime()}`,
  ].join("|");
}
