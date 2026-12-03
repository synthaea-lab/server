import { and, desc, eq, ilike, or } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { containsPattern } from "@/lib/db/errors";
import { agents, cases, hunts } from "@/lib/db/schema";
import { byLastContact } from "@/lib/fleet/silence";

/**
 * What the command bar (⌘K) offers for what was typed: the tenant's hosts, cases and hunts whose
 * name holds the text, a few of each. A literal, case-insensitive substring, like the search
 * page's. Server only for `findJumpTargets`; `jumpQuery` is pure.
 */

export const JUMP_RESULTS_PER_KIND = 5;
export const JUMP_QUERY_MAX = 100;

export type JumpTarget = { kind: "host" | "case" | "hunt"; label: string; detail: string; href: string };

/** The text to look for, trimmed and bounded; null when there is nothing to look for. */
export function jumpQuery(raw: string | null): string | null {
  const text = (raw ?? "").trim().slice(0, JUMP_QUERY_MAX);
  return text.length > 0 ? text : null;
}

export async function findJumpTargets(db: Executor, tenantId: string, text: string): Promise<JumpTarget[]> {
  const pattern = containsPattern(text);
  const [hosts, namedCases, namedHunts] = await Promise.all([
    findHosts(db, tenantId, text, pattern),
    findCases(db, tenantId, pattern),
    findHunts(db, tenantId, pattern),
  ]);
  return [
    ...hosts.map((a) => ({ kind: "host" as const, label: a.hostname ?? a.id, detail: a.ring, href: `/console/hosts/${a.id}` })),
    ...namedCases.map((c) => ({ kind: "case" as const, label: c.title, detail: `${c.severity} · ${c.status.replace("_", " ")}`, href: `/console/cases/${c.id}` })),
    ...namedHunts.map((h) => ({ kind: "hunt" as const, label: h.name, detail: "hunt", href: `/console/hunts/${h.id}` })),
  ];
}

/** The tenant's hosts whose name holds the text, or whose id is it; seen last first. */
function findHosts(db: Executor, tenantId: string, text: string, pattern: string) {
  return db
    .select({ id: agents.id, hostname: agents.hostname, ring: agents.ring })
    .from(agents)
    .where(and(eq(agents.tenantId, tenantId), or(ilike(agents.hostname, pattern), eq(agents.id, text))))
    .orderBy(byLastContact)
    .limit(JUMP_RESULTS_PER_KIND);
}

/** The tenant's cases whose title holds the text; newest first. */
function findCases(db: Executor, tenantId: string, pattern: string) {
  return db
    .select({ id: cases.id, title: cases.title, severity: cases.severity, status: cases.status })
    .from(cases)
    .where(and(eq(cases.tenantId, tenantId), ilike(cases.title, pattern)))
    .orderBy(desc(cases.createdAt))
    .limit(JUMP_RESULTS_PER_KIND);
}

/** The tenant's hunts whose name holds the text; newest first. */
function findHunts(db: Executor, tenantId: string, pattern: string) {
  return db
    .select({ id: hunts.id, name: hunts.name })
    .from(hunts)
    .where(and(eq(hunts.tenantId, tenantId), ilike(hunts.name, pattern)))
    .orderBy(desc(hunts.createdAt))
    .limit(JUMP_RESULTS_PER_KIND);
}
