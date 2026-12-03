import { and, eq, inArray, like, or } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { containsPattern } from "@/lib/db/errors";
import { cases } from "@/lib/db/schema";
import { ACTIVE_CASE_STATUSES } from "@/lib/hunt/search";

/**
 * The case the silent-agent cron opens for an agent that stopped heartbeating, and how it is
 * found again. The case has no column naming its agent, so the text is the link: the title is
 * `Agent Silent: <host name or agent id>` and the description ends with `Enrollment ID: <id>`.
 * The title carries the host name when there is one, so it cannot be searched by agent id (#901).
 *
 * The cron and the host-transition notifier each search that text their own way, and both are
 * kept as they were: matching is a case-sensitive substring or prefix (`like`, wildcards escaped),
 * exactly the filters each caller used, so a lookup here finds the same cases the per-agent
 * `findFirst` used to. Each lookup is
 * one query per tenant instead of one per agent.
 */

// The statuses of a case somebody is still dealing with: a silent agent that one of these cases
// names does not get another (#83). `investigating` is the same case, worked by an analyst; the
// cron used to look for `open` only and opened a new `high` case every run once the first was
// moved. `resolved` and `false_positive` are closed: if the agent is still silent after an analyst
// closed the case, a new case is the alert. (`false_positive` is a verdict on that case, not a
// standing exception for the host.) The list is `ACTIVE_CASE_STATUSES` in `lib/hunt/search.ts`,
// next to `CASE_STATUSES`: any status not in it is closed until it is added there on purpose.

type SilentAgent = { id: string; hostname: string | null; enrollmentId: string; lastSeen: Date | null; createdAt: Date };

/** What a lookup reads back from a case to tell which agent it belongs to. */
export type CaseText = { id: string; title: string; description: string | null };

const SILENT_TITLE_PREFIX = "Agent Silent:";

const enrollmentMark = (enrollmentId: string) => `Enrollment ID: ${enrollmentId}`;

export function silentCaseTitle(agent: Pick<SilentAgent, "id" | "hostname">): string {
  return `${SILENT_TITLE_PREFIX} ${agent.hostname || agent.id}`;
}

export function silentCaseDescription(agent: Pick<SilentAgent, "enrollmentId" | "lastSeen" | "createdAt">): string {
  const lastSeen = agent.lastSeen?.toISOString() ?? `never (enrolled ${agent.createdAt.toISOString()})`;
  return `Agent has not sent heartbeat for >5 minutes. Last seen: ${lastSeen}. ${enrollmentMark(agent.enrollmentId)}`;
}

/**
 * Whether an active case stops the cron from opening another one for `agent`: its title contains
 * the agent id, or its description contains the agent's enrollment mark. Both are substring
 * matches, as the cron has always done them (so `enr-10`'s case also counts for `enr-1`).
 */
export function caseNamesAgent(c: CaseText, agent: Pick<SilentAgent, "id" | "enrollmentId">): boolean {
  return c.title.includes(agent.id) || (c.description ?? "").includes(enrollmentMark(agent.enrollmentId));
}

/** The tenant's active cases (`ACTIVE_CASE_STATUSES`). */
function activeCaseOf(tenantId: string) {
  return and(eq(cases.tenantId, tenantId), inArray(cases.status, [...ACTIVE_CASE_STATUSES]));
}

/**
 * The active cases (`ACTIVE_CASE_STATUSES`) of a tenant that name any of `agents` (see `caseNamesAgent`), in one query.
 * The cron checks each agent against this list, and adds the cases it opens to it.
 */
export async function findActiveCasesNamingAgents(
  db: Executor,
  tenantId: string,
  agents: readonly Pick<SilentAgent, "id" | "enrollmentId">[]
): Promise<CaseText[]> {
  if (agents.length === 0) return [];
  return db
    .select({ id: cases.id, title: cases.title, description: cases.description })
    .from(cases)
    .where(
      and(
        activeCaseOf(tenantId),
        or(
          ...agents.flatMap((a) => [
            like(cases.title, containsPattern(a.id)),
            like(cases.description, containsPattern(enrollmentMark(a.enrollmentId))),
          ])
        )
      )
    );
}

/**
 * The active silent-agent case (`ACTIVE_CASE_STATUSES`) of each of `enrollmentIds` in a tenant, in one query, keyed by
 * enrollment id: a case whose title starts with `Agent Silent:` and whose description contains
 * the enrollment mark. An agent with no such case is absent from the map. With several, the
 * first row returned wins; the query has no order, like the `findFirst` it replaces.
 */
export async function findActiveSilentCases(
  db: Executor,
  tenantId: string,
  enrollmentIds: readonly string[]
): Promise<Map<string, { id: string }>> {
  if (enrollmentIds.length === 0) return new Map();
  const found = await db
    .select({ id: cases.id, description: cases.description })
    .from(cases)
    .where(
      and(
        activeCaseOf(tenantId),
        like(cases.title, `${SILENT_TITLE_PREFIX}%`),
        or(...enrollmentIds.map((id) => like(cases.description, containsPattern(enrollmentMark(id)))))
      )
    );
  return firstCaseOfEach(found, enrollmentIds);
}

/**
 * The first of `found` whose description holds each enrollment mark, keyed by enrollment id; an
 * enrollment id no case names is absent. A substring match, so `enr-10`'s case also counts for `enr-1`.
 */
export function firstCaseOfEach(
  found: readonly Pick<CaseText, "id" | "description">[],
  enrollmentIds: readonly string[]
): Map<string, { id: string }> {
  const byEnrollment = new Map<string, { id: string }>();
  for (const enrollmentId of enrollmentIds) {
    const c = found.find((row) => (row.description ?? "").includes(enrollmentMark(enrollmentId)));
    if (c) byEnrollment.set(enrollmentId, { id: c.id });
  }
  return byEnrollment;
}
