import { z } from "zod";

/**
 * The server's domain unions — the small sets of strings a row's `ring`, `severity`, `status`,
 * `kind` or `trigger` column may hold — in one place, each with the zod schema that reads one from
 * a request or narrows one off a row. The database stores them as `text` (see
 * [`lib/db/schema.ts`](./db/schema.ts)), so this is where the allowed values are written down;
 * [`docs/data-model.md`](../docs/data-model.md) describes them in prose.
 *
 * **Why it is built this way.** Each union used to be declared next to the code that first needed
 * it (severity in two places with two orderings), so a reader could not tell the whole set from any
 * one site and a query parameter reached a query unchecked. The feature modules now take their
 * union from here and keep their own logic (how severity ranks, which statuses are active); a read
 * boundary narrows a `text` column with the matching guard instead of an `as` cast. Turning the
 * columns into PostgreSQL enums or `CHECK` constraints is a schema change tracked separately.
 *
 * This module depends only on zod, so client components can import a union without reaching
 * server-only code.
 */

/** The rings a release reaches before prod, in rollout order. */
export const CANARY_RINGS = ["canary_0", "canary_1", "canary_2"] as const;
export const RINGS = [...CANARY_RINGS, "prod"] as const;
export type Ring = (typeof RINGS)[number];
export const RingSchema = z.enum(RINGS);

export function isRing(value: string): value is Ring {
  return RingSchema.safeParse(value).success;
}

/** Every detection and case severity, least severe first (the order `severityRank` reads). */
export const SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const SeveritySchema = z.enum(SEVERITIES);

export function isSeverity(value: string): value is Severity {
  return SeveritySchema.safeParse(value).success;
}

/** Every case status: `open` and `investigating` are open work, the other two close a case. */
export const CASE_STATUSES = ["open", "investigating", "resolved", "false_positive"] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
export const CaseStatusSchema = z.enum(CASE_STATUSES);

export function isCaseStatus(value: string): value is CaseStatus {
  return CaseStatusSchema.safeParse(value).success;
}

/** Every release status. A binary release never reaches `rolled_back`; a content release can. */
export const RELEASE_STATUSES = ["active", "halted", "rolled_back"] as const;
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number];
export const ReleaseStatusSchema = z.enum(RELEASE_STATUSES);

/** Every prevalence kind: the sort of entity a sighting counts across a fleet. */
export const PREVALENCE_KINDS = ["sha256", "image_path", "transition", "domain"] as const;
export type PrevalenceKind = (typeof PREVALENCE_KINDS)[number];
export const PrevalenceKindSchema = z.enum(PREVALENCE_KINDS);

export function isPrevalenceKind(value: string): value is PrevalenceKind {
  return PrevalenceKindSchema.safeParse(value).success;
}

/** What set a hunt run going: a person asked for it, or its schedule came due. */
export const RUN_TRIGGERS = ["manual", "schedule"] as const;
export type RunTrigger = (typeof RUN_TRIGGERS)[number];
export const RunTriggerSchema = z.enum(RUN_TRIGGERS);
