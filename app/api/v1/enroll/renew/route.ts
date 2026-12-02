import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { readJsonBody } from "@/lib/http/json-body";
import { authenticateAgent } from "@/lib/access/agent-auth";
import { extractEnrollmentId } from "@/lib/access/tenant";
import { loadIssuingCa, signCsrOrReject } from "@/lib/enrollment/issuance";
import { renewAgentCertificate } from "@/lib/ingest/agent-enrollment";

const RenewSchema = z.object({
  /** A fresh PKCS#10 CSR; the renewed certificate keeps the agent's existing enrollment id as its CN. */
  csr: z.string().min(1),
});

/**
 * POST /api/v1/enroll/renew
 * An already-enrolled host renews its certificate before it expires. Unlike bootstrap enrolment,
 * the host authenticates with the certificate it already holds (mTLS), so this route requires a
 * client certificate at the proxy. The renewed certificate keeps the agent's enrollment id — the CN
 * of the presented certificate — so its identity is unbroken.
 *
 * Response: 200 with the new certificate and its expiry. 400 for a bad CSR, 503 when no CA is
 * provisioned. The mTLS and proxy checks of {@link authenticateAgent} answer 401/403 themselves.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateAgent(req);
    if ("response" in auth) return auth.response;
    const { agent } = auth;

    const enrollmentId = extractEnrollmentId(req.headers.get("X-Client-Cert-Subject") ?? "");
    if (!enrollmentId) {
      return NextResponse.json({ error: "Invalid certificate subject" }, { status: 400 });
    }

    const read = await readJsonBody(req);
    if ("response" in read) return read.response;
    const { csr } = RenewSchema.parse(read.body);

    const issuing = await loadIssuingCa();
    if ("response" in issuing) return issuing.response;

    const signed = await signCsrOrReject(issuing.ca, csr, enrollmentId);
    if ("response" in signed) return signed.response;

    await renewAgentCertificate(db, { agentId: agent.id, tenantId: agent.tenantId, certificate: signed.certificate });

    return NextResponse.json({
      status: "renewed",
      certificatePem: signed.certificate.certificatePem,
      notAfter: signed.certificate.notAfter.toISOString(),
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: "Invalid payload", details: error.errors }, { status: 400 });
    }
    console.error("Certificate renewal error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
