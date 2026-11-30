import type { CaseStatus } from "@/lib/hunt/search";

/**
 * The verdicts offered on a case in each status, the next step first. Pure, and safe in a client
 * bundle: the buttons are tested without rendering anything.
 */
export type CaseStatusAction = { status: CaseStatus; label: string; primary: boolean };

const INVESTIGATE: CaseStatusAction = { status: "investigating", label: "Investigate", primary: true };
const RESOLVE: CaseStatusAction = { status: "resolved", label: "Resolve", primary: false };
const FALSE_POSITIVE: CaseStatusAction = { status: "false_positive", label: "False positive", primary: false };
const REOPEN: CaseStatusAction = { status: "open", label: "Reopen", primary: false };

export function statusActions(status: string): CaseStatusAction[] {
  if (status === "open") return [INVESTIGATE, RESOLVE, FALSE_POSITIVE];
  if (status === "investigating") return [{ ...RESOLVE, primary: true }, FALSE_POSITIVE];
  if (status === "resolved" || status === "false_positive") return [REOPEN];
  return [INVESTIGATE, RESOLVE, FALSE_POSITIVE];
}
