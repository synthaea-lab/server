import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { recordAudit, SYSTEM_ACTOR } from "@/lib/audit";
import type { Db, Executor } from "@/lib/db";
import { agents } from "@/lib/db/schema";
import type { IssuedCertificate } from "@/lib/enrollment/ca";

/** An enrolled agent, as the enrollment and the agent routes that read its certificate know it. */
export type EnrolledAgent = { id: string; tenantId: string; ring: string };

export type Enrollment = {
  tenantId: string;
  /** The admin enrolling the agent, named in the audit row. */
  userId: string;
  enrollmentId: string;
  hostname?: string;
  version?: string;
};

/** The agent enrolled under `enrollmentId`, of any tenant (the id is unique across them), or `null`. */
export async function findEnrolledAgent(db: Executor, enrollmentId: string): Promise<EnrolledAgent | null> {
  const [agent] = await db
    .select({ id: agents.id, tenantId: agents.tenantId, ring: agents.ring })
    .from(agents)
    .where(eq(agents.enrollmentId, enrollmentId));
  return agent ?? null;
}

/**
 * Adds an agent to the tenant's fleet, in the ring new agents start in. The agent and its audit
 * row commit together: an enrollment never lands without its entry.
 */
export async function enrollAgent(db: Db, enrollment: Enrollment): Promise<{ id: string; ring: string }> {
  const { tenantId, userId, enrollmentId, hostname, version } = enrollment;
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(agents)
      .values({ tenantId, enrollmentId, hostname, version, lastSeen: new Date() })
      .returning({ id: agents.id, ring: agents.ring });
    await recordAudit(tx, {
      tenantId,
      userId,
      action: "enrollment.create",
      resource: `agents/${created.id}`,
      details: { enrollmentId, hostname, version },
    });
    return created;
  });
}

/** The enrollment id the server assigns a self-enrolling host: unguessable and comma-free (it is a cert CN). */
export function generateEnrollmentId(): string {
  return `agent-${randomBytes(16).toString("hex")}`;
}

/** A host enrolling itself at `POST /api/v1/enroll`: the token gave the tenant and ring, the CA the certificate. */
export type SelfEnrollment = {
  tenantId: string;
  /** The id the server assigned ({@link generateEnrollmentId}); the certificate's subject CN. */
  enrollmentId: string;
  /** The ring the consuming token carried. */
  ring: string;
  hostname?: string;
  version?: string;
  certificate: IssuedCertificate;
};

/**
 * Adds a self-enrolled agent to the fleet with the certificate the CA just issued, recording the
 * cert's identity on the row so a later renewal or revocation can find it. The agent, its certificate
 * columns and the audit row commit together, as {@link enrollAgent}'s do.
 */
export async function enrollAgentWithCertificate(db: Db, enrollment: SelfEnrollment): Promise<{ id: string; ring: string }> {
  const { tenantId, enrollmentId, ring, hostname, version, certificate } = enrollment;
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(agents)
      .values({
        tenantId,
        enrollmentId,
        ring,
        hostname,
        version,
        lastSeen: new Date(),
        certSerial: certificate.serialHex,
        certFingerprint: certificate.fingerprintSha256,
        certIssuedAt: new Date(),
        certNotAfter: certificate.notAfter,
        certStatus: "active",
      })
      .returning({ id: agents.id, ring: agents.ring });
    await recordAudit(tx, {
      tenantId,
      userId: SYSTEM_ACTOR,
      action: "enrollment.self",
      resource: `agents/${created.id}`,
      details: {
        enrollmentId,
        hostname,
        version,
        certSerial: certificate.serialHex,
        certFingerprint: certificate.fingerprintSha256,
      },
    });
    return created;
  });
}

/** A host renewing its certificate at `POST /api/v1/enroll/renew`: the agent it already authenticated as. */
export type CertificateRenewal = {
  agentId: string;
  tenantId: string;
  certificate: IssuedCertificate;
};

/**
 * Replaces an agent's certificate columns with a freshly issued certificate, keeping the same
 * enrollment id (the new certificate carries the same subject CN), and audits the renewal. The
 * update and its audit row commit together.
 */
export async function renewAgentCertificate(db: Db, renewal: CertificateRenewal): Promise<void> {
  const { agentId, tenantId, certificate } = renewal;
  await db.transaction(async (tx) => {
    await tx
      .update(agents)
      .set({
        certSerial: certificate.serialHex,
        certFingerprint: certificate.fingerprintSha256,
        certIssuedAt: new Date(),
        certNotAfter: certificate.notAfter,
        certStatus: "active",
      })
      .where(eq(agents.id, agentId));
    await recordAudit(tx, {
      tenantId,
      userId: SYSTEM_ACTOR,
      action: "enrollment.renew",
      resource: `agents/${agentId}`,
      details: { certSerial: certificate.serialHex, certFingerprint: certificate.fingerprintSha256 },
    });
  });
}
