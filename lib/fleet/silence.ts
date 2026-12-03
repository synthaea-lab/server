import { and, desc, gte, isNull, lt, or, sql } from "drizzle-orm";
import { agents } from "@/lib/db/schema";

/**
 * The rule of [`lastContact`](./health.ts) as query fragments: an agent that has never sent a
 * heartbeat counts from its enrollment, so it is not silent the moment it enrolls and is once the
 * threshold has passed without one. Server only.
 */

/** Agents whose last contact is at or after `threshold`. */
export function heardSince(threshold: Date) {
  return or(gte(agents.lastSeen, threshold), and(isNull(agents.lastSeen), gte(agents.createdAt, threshold)));
}

/** Agents whose last contact is before `threshold`. */
export function silentSince(threshold: Date) {
  return or(lt(agents.lastSeen, threshold), and(isNull(agents.lastSeen), lt(agents.createdAt, threshold)));
}

/** Most recent contact first. */
export const byLastContact = desc(sql`coalesce(${agents.lastSeen}, ${agents.createdAt})`);
