import { Prisma, PrismaClient } from "@prisma/client";
import type { Db, Tx } from "@/lib/db";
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

export interface AuditEntry {
  tenantId: string;
  userId: string;
  action: AuditAction;
  resource: string;
  details?: Prisma.InputJsonValue;
}

/** A Prisma client or transaction: what a module not moved to Drizzle yet passes. */
type PrismaAuditWriter = Pick<PrismaClient | Prisma.TransactionClient, "auditLog">;

/**
 * A client or an open transaction, of either ORM, that can insert an audit row. Both while the
 * modules move from Prisma to Drizzle: each passes its own transaction, so the change and its
 * audit row still commit together. Prisma's half goes when the last module has moved.
 */
export type AuditWriter = PrismaAuditWriter | Db | Tx;

function isPrismaWriter(writer: AuditWriter): writer is PrismaAuditWriter {
  return "auditLog" in writer;
}

/**
 * Writes one audit row. Pass the transaction the audited mutation runs in, so the mutation and
 * its audit row commit together or not at all: a mutation must never land without its entry.
 */
export async function recordAudit(writer: AuditWriter, entry: AuditEntry): Promise<void> {
  if (isPrismaWriter(writer)) {
    await writer.auditLog.create({ data: entry });
    return;
  }
  await writer.insert(auditLogs).values({ ...entry, details: entry.details ?? null });
}
