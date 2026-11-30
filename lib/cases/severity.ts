/**
 * The detection severity scale: how a severity ranks and compares. The scale itself
 * (`SEVERITIES`, least severe first) is a domain union in [`lib/domain.ts`](../domain.ts), re-exported
 * here so the rank helpers and their one home travel together. Pure and dependency-free: client
 * components import it (through `lib/hunt`).
 */

import { SEVERITIES } from "@/lib/domain";

export { SEVERITIES, isSeverity, type Severity } from "@/lib/domain";

/** Position on the scale; an unknown severity ranks below every known one (-1). */
export function severityRank(severity: string): number {
  return SEVERITIES.findIndex((known) => known === severity);
}

/** True when `candidate` is strictly more severe than `current`. */
export function outranks(candidate: string, current: string): boolean {
  return severityRank(candidate) > severityRank(current);
}

/** True when `candidate` is at least as severe as `current`. */
export function ranksAtLeast(candidate: string, current: string): boolean {
  return severityRank(candidate) >= severityRank(current);
}
