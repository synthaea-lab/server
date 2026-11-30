import { SEVERITY_ORDER } from "@/lib/ui/tone";

/**
 * How a fleet case spread: each host it reached, in the order the shared file or account first
 * showed on it, with its detections there. Pure; the fleet case page draws it.
 */
export type SpreadHost = { agentId: string; first: Date; last: Date; detections: number; worst: string; caseId: string | null };

type SpreadDetection = { agentId: string; timestamp: Date; severity: string; caseId: string | null };

/** A severity's place, most severe first; one the console does not know is after every known one. */
function rank(severity: string): number {
  const place = (SEVERITY_ORDER as readonly string[]).indexOf(severity);
  return place === -1 ? SEVERITY_ORDER.length : place;
}

export function spreadOrder(detections: SpreadDetection[]): SpreadHost[] {
  const hosts = new Map<string, SpreadHost>();
  for (const d of detections) {
    const host = hosts.get(d.agentId);
    if (!host) {
      hosts.set(d.agentId, { agentId: d.agentId, first: d.timestamp, last: d.timestamp, detections: 1, worst: d.severity, caseId: d.caseId });
      continue;
    }
    host.detections += 1;
    if (d.timestamp < host.first) host.first = d.timestamp;
    if (d.timestamp > host.last) host.last = d.timestamp;
    if (rank(d.severity) < rank(host.worst)) host.worst = d.severity;
    host.caseId ??= d.caseId;
  }
  return Array.from(hosts.values()).sort((a, b) => a.first.getTime() - b.first.getTime() || a.agentId.localeCompare(b.agentId));
}
