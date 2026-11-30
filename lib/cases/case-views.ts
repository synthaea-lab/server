/**
 * The views of the case list: the cases still waiting for a person (the default, since that is
 * the list an analyst works from), the closed ones, or all. Pure; the page reads `?view=`.
 */

export const CASE_VIEWS = [
  { key: "open", label: "Open", statuses: ["open", "investigating"] },
  { key: "closed", label: "Closed", statuses: ["resolved", "false_positive"] },
  { key: "all", label: "All", statuses: null },
] as const;

export type CaseView = (typeof CASE_VIEWS)[number];

/** The view a `?view=` value names; anything else, or nothing, is the open cases. */
export function caseView(param: string | string[] | undefined): CaseView {
  return CASE_VIEWS.find((view) => view.key === param) ?? CASE_VIEWS[0];
}

/** How many cases each view holds, from a count per stored status. */
export function countByView(byStatus: Record<string, number>): Record<CaseView["key"], number> {
  const total = Object.values(byStatus).reduce((sum, n) => sum + n, 0);
  const sum = (statuses: readonly string[]) => statuses.reduce((n, status) => n + (byStatus[status] ?? 0), 0);
  return { open: sum(CASE_VIEWS[0].statuses), closed: sum(CASE_VIEWS[1].statuses), all: total };
}
