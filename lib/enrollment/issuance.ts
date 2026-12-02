import { NextResponse } from "next/server";
import {
  loadEnrollmentCa,
  CaUnprovisionedError,
  CsrInvalidError,
  type EnrollmentCa,
  type IssuedCertificate,
} from "@/lib/enrollment/ca";

/**
 * How long an issued agent certificate is valid. Short by design: a renewed certificate is the
 * routine case ({@link renewAgentCertificate}), so a lost or stolen key stops working on its own
 * before long even if revocation never reaches it.
 */
export const CERTIFICATE_VALIDITY_DAYS = 30;

/**
 * Loads the deployment's enrollment CA for a route, mapping an unprovisioned CA to the 503 the
 * agent should see — issuance is a server-side capability that is simply off until an operator
 * provisions it, not the agent's fault. Any other failure is a real error and propagates.
 */
export async function loadIssuingCa(): Promise<{ ca: EnrollmentCa } | { response: NextResponse }> {
  try {
    return { ca: await loadEnrollmentCa(process.env) };
  } catch (error) {
    if (error instanceof CaUnprovisionedError) {
      console.error("Enrollment CA not provisioned:", error);
      return { response: NextResponse.json({ error: "Certificate issuance is not configured" }, { status: 503 }) };
    }
    throw error;
  }
}

/**
 * Signs a CSR into a certificate for `enrollmentId`, mapping a malformed or unverifiable request to
 * the 400 the agent should see — resending the same bytes cannot help, so it is the caller's fault.
 */
export async function signCsrOrReject(
  ca: EnrollmentCa,
  csrPem: string,
  enrollmentId: string,
): Promise<{ certificate: IssuedCertificate } | { response: NextResponse }> {
  try {
    return { certificate: await ca.signCertificateRequest(csrPem, enrollmentId, CERTIFICATE_VALIDITY_DAYS) };
  } catch (error) {
    if (error instanceof CsrInvalidError) {
      return { response: NextResponse.json({ error: "Certificate-signing request is invalid" }, { status: 400 }) };
    }
    throw error;
  }
}
