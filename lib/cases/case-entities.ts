import { eventSummary } from "@/lib/detections/event-summary";

/**
 * What a case's detections involve, gathered once for the case page's side column: the hosts, the
 * accounts, the files (by hash, with the image that ran) and the techniques, each listed once, in
 * the order the detections first show them. Pure.
 */
export type CaseEntities = {
  hostIds: string[];
  users: string[];
  files: { sha256: string; image: string | null }[];
  techniques: string[];
};

type DetectionLike = { agentId: string; technique: string; event: unknown };

function pushOnce<T>(list: T[], seen: Set<string>, key: string, value: T) {
  if (seen.has(key)) return;
  seen.add(key);
  list.push(value);
}

export function caseEntities(detections: DetectionLike[]): CaseEntities {
  const entities: CaseEntities = { hostIds: [], users: [], files: [], techniques: [] };
  const seen = { host: new Set<string>(), user: new Set<string>(), file: new Set<string>(), technique: new Set<string>() };
  for (const detection of detections) {
    const summary = eventSummary(detection.event);
    pushOnce(entities.hostIds, seen.host, detection.agentId, detection.agentId);
    pushOnce(entities.techniques, seen.technique, detection.technique, detection.technique);
    if (summary.user) pushOnce(entities.users, seen.user, summary.user, summary.user);
    if (summary.sha256) pushOnce(entities.files, seen.file, summary.sha256, { sha256: summary.sha256, image: summary.process });
  }
  return entities;
}
