/**
 * The meaning a badge, a dot or a callout carries, independent of its colors: the console maps
 * a domain state (a severity, a host status, a run result) to a tone here, and
 * `components/ui/tone-classes.ts` maps the tone to classes. Pure, and safe in a client bundle.
 */
import { ownValue } from "@/lib/ui/own-value";
import type { Severity } from "@/lib/domain";

export type Tone = "neutral" | "accent" | "info" | "success" | "caution" | "warning" | "danger";

const SEVERITY_TONE: Record<string, Tone> = {
  critical: "danger",
  high: "warning",
  medium: "caution",
  low: "info",
};

/** A detection's or a case's severity; one the console does not know is neutral. */
export function severityTone(severity: string): Tone {
  return ownValue(SEVERITY_TONE, severity) ?? "neutral";
}

const CASE_STATUS_TONE: Record<string, Tone> = {
  open: "danger",
  investigating: "caution",
  resolved: "success",
  false_positive: "neutral",
};

/** A host case's or a fleet case's status; one the console does not know is neutral. */
export function caseStatusTone(status: string): Tone {
  return ownValue(CASE_STATUS_TONE, status) ?? "neutral";
}

const CASE_STATUS_LABEL: Record<string, string> = {
  open: "Open",
  investigating: "Investigating",
  resolved: "Resolved",
  false_positive: "False positive",
};

/** A case status as a person reads it; one the console does not know is shown as stored. */
export function caseStatusLabel(status: string): string {
  return ownValue(CASE_STATUS_LABEL, status) ?? status;
}

/**
 * How severe a severity is, most severe first, for sorting and for counting by severity — the
 * display order, the reverse of `SEVERITIES` in [`lib/domain.ts`](../domain.ts). `satisfies` binds
 * it to the same union, so the two cannot drift apart.
 */
export const SEVERITY_ORDER = ["critical", "high", "medium", "low"] as const satisfies readonly Severity[];
