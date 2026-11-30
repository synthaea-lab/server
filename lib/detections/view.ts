/**
 * What the console shows of a detection. Pure, and safe in a client bundle.
 */

/** Longest rule title a row shows; the rule's own file has the rest. */
export const DETECTION_TITLE_MAX = 200;

/**
 * The detection's rule title, when its `meta` has one (`parseDetectionPayload` stores a structured
 * detection's `title` there); null for an older agent's detection, which carries only a technique.
 */
export function detectionTitle(meta: unknown): string | null {
  if (typeof meta !== "object" || meta === null) return null;
  const title = (meta as Record<string, unknown>).title;
  return typeof title === "string" && title ? title.slice(0, DETECTION_TITLE_MAX) : null;
}
