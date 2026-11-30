import type { PrismaClient } from "@prisma/client";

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

export async function findJumpTargets(db: Pick<PrismaClient, "agent" | "case" | "hunt">, tenantId: string, text: string): Promise<JumpTarget[]> {
  const contains = { contains: text, mode: "insensitive" as const };
  const [agents, cases, hunts] = await Promise.all([
    db.agent.findMany({ where: { tenantId, OR: [{ hostname: contains }, { id: text }] }, orderBy: { lastSeen: "desc" }, take: JUMP_RESULTS_PER_KIND, select: { id: true, hostname: true, ring: true } }),
    db.case.findMany({ where: { tenantId, title: contains }, orderBy: { createdAt: "desc" }, take: JUMP_RESULTS_PER_KIND, select: { id: true, title: true, severity: true, status: true } }),
    db.hunt.findMany({ where: { tenantId, name: contains }, orderBy: { createdAt: "desc" }, take: JUMP_RESULTS_PER_KIND, select: { id: true, name: true } }),
  ]);
  return [
    ...agents.map((a) => ({ kind: "host" as const, label: a.hostname ?? a.id, detail: a.ring, href: `/console/hosts/${a.id}` })),
    ...cases.map((c) => ({ kind: "case" as const, label: c.title, detail: `${c.severity} · ${c.status.replace("_", " ")}`, href: `/console/cases/${c.id}` })),
    ...hunts.map((h) => ({ kind: "hunt" as const, label: h.name, detail: "hunt", href: `/console/hunts/${h.id}` })),
  ];
}
