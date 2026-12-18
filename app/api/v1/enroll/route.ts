import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { readJsonBody } from "@/lib/http/json-body";
import { verifyProxyAuth } from "@/lib/access/tenant";
import { enrollmentCaCertificatePem } from "@/lib/env";
import { consumeEnrollmentToken, EnrollmentTokenRejectedError } from "@/lib/enrollment/tokens";
import { loadIssuingCa, signCsrOrReject } from "@/lib/enrollment/issuance";
import { enrollAgentWithCertificate, generateEnrollmentId } from "@/lib/ingest/agent-enrollment";

const EnrollSchema = z.object({
  /** The one-time enrollment token an admin minted; the whole credential for this unauthenticated route. */
  token: z.string().min(1),
  /** The host's PKCS#10 certificate-signing request, PEM-encoded; the host keeps the matching key. */
  csr: z.string().min(1),
  // Self-declared and later shown in alarms: bounded and printable, as `POST /api/enrollment`'s is.
  hostname: z
    .string()
    .max(253)
    // eslint-disable-next-line no-control-regex
    .regex(/^[^\x00-\x1f\x7f]*$/)
    .optional(),
  version: z.string().max(100).optional(),
});

/**
 * POST /api/v1/enroll
 * A host enrols itself and receives its first certificate. This is the one agent route reachable
 * without a client certificate — the host does not have one yet — so it is authenticated by the
 * enrollment token in its body, not by mTLS. nginx still requires the proxy secret, so the route
 * cannot be reached except through the proxy.
 *
 * The server, not the host, names the agent: it ignores the CSR's subject and issues a certificate
 * whose CN is a server-generated enrollment id. The token carries the tenant and ring the new agent
 * joins. One token use is spent per enrolment, atomically.
 *
 * Response: 201 with the agent's id, enrollment id, tenant id, ring, the issued certificate, and the CA
 * certificate it chains to. 401 for a rejected token, 400 for a bad CSR, 503 when no CA is
 * provisioned (issuance is off until an operator configures it).
 */
export async function POST(req: NextRequest) {
  try {
    try {
      verifyProxyAuth(req);
    } catch (error) {
      console.error("Proxy auth failed:", error);
      return NextResponse.json({ error: "Forbidden - request did not come through the proxy" }, { status: 403 });
    }

    const read = await readJsonBody(req);
    if ("response" in read) return read.response;
    const { token, csr, hostname, version } = EnrollSchema.parse(read.body);

    // Load the CA before spending a token use: an unprovisioned CA is the server's state, not the
    // host's fault, and must not cost the admin a use of the token.
    const issuing = await loadIssuingCa();
    if ("response" in issuing) return issuing.response;

    let consumed;
    try {
      consumed = await consumeEnrollmentToken(db, token);
    } catch (error) {
      if (error instanceof EnrollmentTokenRejectedError) {
        return NextResponse.json({ error: "Enrollment token rejected" }, { status: 401 });
      }
      throw error;
    }

    const enrollmentId = generateEnrollmentId();
    const signed = await signCsrOrReject(issuing.ca, csr, enrollmentId);
    if ("response" in signed) return signed.response;

    const agent = await enrollAgentWithCertificate(db, {
      tenantId: consumed.tenantId,
      enrollmentId,
      ring: consumed.ring,
      hostname,
      version,
      certificate: signed.certificate,
    });

    return NextResponse.json(
      {
        status: "enrolled",
        agentId: agent.id,
        enrollmentId,
        tenantId: consumed.tenantId,
        ring: agent.ring,
        certificatePem: signed.certificate.certificatePem,
        caCertificatePem: enrollmentCaCertificatePem(process.env),
        notAfter: signed.certificate.notAfter.toISOString(),
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid payload", details: error.errors }, { status: 400 });
    }
    console.error("Enrollment error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
