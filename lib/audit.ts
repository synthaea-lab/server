import type { Executor } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema";

/** Every action string the control plane writes to `audit_logs`. */
export type AuditAction =
  | "agent.ring.assignment"
  | "case.narrative.generate"
  | "case.status.change"
  | "content.ioc_feed.stage"
  | "content.release.auto_halt"
  | "content.release.create"
  | "content.release.halt"
  | "content.release.rollback"
  | "corpus.version.finalize"
  | "enrollment.create"
  | "enrollment.renew"
  | "enrollment.self"
  | "enrollment.token.mint"
  | "ml.calibration.recalibrate"
  | "ml.calibration.reset"
  | "notify.channel.create"
  | "notify.channel.delete"
  | "notify.channel.disable"
  | "notify.channel.enable"
  | "notify.channel.resend_failed"
  | "notify.channel.rotate_secret"
  | "notify.channel.test"
  | "notify.channel.update"
  | "release.create"
  | "tenant.create";

/**
 * A value the `details` column stores as JSON. An object's member may be `undefined`, as an optional
 * field is: JSON leaves it out, as Prisma's `InputJsonValue` did.
 */
export type AuditDetail =
  | string
  | number
  | boolean
  | null
  | readonly AuditDetail[]
  | { readonly [key: string]: AuditDetail | undefined };

/**
 * The audit actor for an action no human initiated: a scheduler run, or a host enrolling or
 * renewing its own certificate with a token rather than a session. Recorded in `userId` where a
 * session would otherwise supply a user id.
 */
export const SYSTEM_ACTOR = "system";

export interface AuditEntry {
  tenantId: string;
  userId: string;
  action: AuditAction;
  resource: string;
  details?: AuditDetail;
}

/**
 * Writes one audit row. Pass the transaction the audited mutation runs in, so the mutation and
 * its audit row commit together or not at all: a mutation must never land without its entry.
 */
export async function recordAudit(db: Executor, entry: AuditEntry): Promise<void> {
  await db.insert(auditLogs).values({ ...entry, details: entry.details ?? null });
}
