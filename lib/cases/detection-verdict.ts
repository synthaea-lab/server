import { eq, inArray, or } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { cases, detections, fleetCases } from "@/lib/db/schema";

/** Builds the subqueries the condition embeds; they run as part of the statement it is put in. */
const subquery = new QueryBuilder();

/**
 * The detections an analyst judged false positives (#78). A `Detection` carries no verdict of its
 * own: the analyst marks the case it was grouped into, its host `Case` or its `FleetCase`, with
 * `status = "false_positive"`. Severity says nothing about whether a detection was wrong, so it is
 * not part of this filter.
 *
 * A verdict lags its detection: a detection not yet grouped, or grouped into a case nobody has
 * triaged, is not counted here, whatever it turns out to be.
 *
 * Nothing writes a case status yet (#12), so today this matches no detection. A fleet case's
 * verdict also covers the detections joined to it after the verdict (#86).
 *
 * A condition on `detections`, for a query builder statement's `where`.
 */
export const analystMarkedFalsePositive = or(
  inArray(detections.caseId, subquery.select({ id: cases.id }).from(cases).where(eq(cases.status, "false_positive"))),
  inArray(detections.fleetCaseId, subquery.select({ id: fleetCases.id }).from(fleetCases).where(eq(fleetCases.status, "false_positive")))
);
