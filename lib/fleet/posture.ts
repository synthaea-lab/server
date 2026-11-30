import { and, desc, eq, inArray } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { cases, detections } from "@/lib/db/schema";
import type { FleetAgent } from "@/lib/fleet/fleet";
import { TACTICS, tacticOf, type TacticId } from "@/lib/attack/tactics";
import { UNSETTLED_CASE_STATUSES } from "@/lib/cases/unsettled";
import { SEVERITY_ORDER } from "@/lib/ui/tone";

/**
 * The fleet's posture, for the home page: every host, and for each one whether it is under attack,
 * how badly (the worst severity of its open cases' detections) and how far the attack got (the
 * ATT&CK tactics those detections reached). A host is under attack while it has an open case,
 * however old: an unclosed case is an unanswered attack. The loader reads; the fold is pure.
 */

/** The most detections of open cases the posture reads; a fleet under that many is the alpha's scale. */
export const POSTURE_DETECTIONS_READ = 5_000;

export type HostPosture = {
  agent: FleetAgent;
  /** The worst severity among the host's open cases' detections; null when it is not under attack. */
  threat: string | null;
  openCases: number;
  tactics: TacticId[];
  /** The newest detection of the host's open cases. */
  lastActivity: Date | null;
  /** Its newest open case, the one to open first. */
  latestCaseId: string | null;
};

export type FleetPosture = { hosts: HostPosture[]; underAttack: HostPosture[]; truncated: boolean };

type OpenDetection = { agentId: string; caseId: string | null; technique: string; severity: string; timestamp: Date };

function severityRank(severity: string | null): number {
  const rank = severity === null ? -1 : (SEVERITY_ORDER as readonly string[]).indexOf(severity);
  return rank === -1 ? SEVERITY_ORDER.length : rank;
}

/** Hosts in the order to look at them: under attack, worst first and latest first; then the rest, as the fleet orders them. */
export function foldPosture(agents: FleetAgent[], detections: OpenDetection[]): HostPosture[] {
  const byHost = new Map<string, OpenDetection[]>();
  for (const detection of detections) byHost.set(detection.agentId, [...(byHost.get(detection.agentId) ?? []), detection]);
  const hosts = agents.map((agent): HostPosture => {
    const own = byHost.get(agent.id) ?? [];
    const newest = own.reduce<OpenDetection | null>((best, d) => (!best || d.timestamp > best.timestamp ? d : best), null);
    const reached = new Set(own.map((d) => tacticOf(d.technique)).filter((t): t is TacticId => t !== null));
    return {
      agent,
      threat: own.reduce<string | null>((worst, d) => (severityRank(d.severity) < severityRank(worst) ? d.severity : worst), null),
      openCases: new Set(own.map((d) => d.caseId)).size,
      tactics: TACTICS.map((t) => t.id).filter((id) => reached.has(id)),
      lastActivity: newest?.timestamp ?? null,
      latestCaseId: newest?.caseId ?? null,
    };
  });
  const attacked = hosts
    .filter((h) => h.threat !== null)
    .sort((a, b) => severityRank(a.threat) - severityRank(b.threat) || (b.lastActivity?.getTime() ?? 0) - (a.lastActivity?.getTime() ?? 0));
  return [...attacked, ...hosts.filter((h) => h.threat === null)];
}

export async function loadFleetPosture(db: Executor, tenantId: string, agents: FleetAgent[]): Promise<FleetPosture> {
  const openDetections = await db
    .select({
      agentId: detections.agentId,
      caseId: detections.caseId,
      technique: detections.technique,
      severity: detections.severity,
      timestamp: detections.timestamp,
    })
    .from(detections)
    .innerJoin(cases, eq(cases.id, detections.caseId))
    .where(and(eq(detections.tenantId, tenantId), inArray(cases.status, [...UNSETTLED_CASE_STATUSES])))
    .orderBy(desc(detections.timestamp))
    .limit(POSTURE_DETECTIONS_READ + 1);
  const hosts = foldPosture(agents, openDetections.slice(0, POSTURE_DETECTIONS_READ));
  return { hosts, underAttack: hosts.filter((h) => h.threat !== null), truncated: openDetections.length > POSTURE_DETECTIONS_READ };
}
