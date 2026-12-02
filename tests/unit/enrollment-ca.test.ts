import "reflect-metadata";
import { describe, it, expect, beforeAll } from "vitest";
import * as x509 from "@peculiar/x509";
import { loadEnrollmentCa, enrollmentCaMaterial, CaUnprovisionedError, CsrInvalidError } from "@/lib/enrollment/ca";
import { devEnrollmentCa, agentCsr } from "../helpers/enrollment-crypto";

describe("enrollment CA", () => {
  let ca: Awaited<ReturnType<typeof devEnrollmentCa>>;

  beforeAll(async () => {
    ca = await devEnrollmentCa();
  });

  it("signs a CSR into a client certificate whose subject is the server-chosen enrollment id", async () => {
    const authority = await loadEnrollmentCa(ca.env);

    const issued = await authority.signCertificateRequest(await agentCsr("CN=whatever-the-agent-asked"), "agent-abc123", 30);

    const certificate = new x509.X509Certificate(issued.certificatePem);
    expect(certificate.subject).toBe("CN=agent-abc123, O=Synthaea, OU=Agents");
    const eku = certificate.getExtension(x509.ExtendedKeyUsageExtension);
    expect(eku?.usages).toContain(x509.ExtendedKeyUsage.clientAuth);
  });

  it("issues a certificate that chains to the CA and expires after the requested validity", async () => {
    const authority = await loadEnrollmentCa(ca.env);

    const issued = await authority.signCertificateRequest(await agentCsr(), "agent-chain", 30);

    const certificate = new x509.X509Certificate(issued.certificatePem);
    expect(await certificate.verify({ publicKey: ca.certificate.publicKey, signatureOnly: true })).toBe(true);
    const days = (issued.notAfter.getTime() - Date.now()) / 864e5;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
    expect(issued.fingerprintSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("fails closed when the CA is not provisioned", async () => {
    expect(enrollmentCaMaterial({})).toBeUndefined();
    await expect(loadEnrollmentCa({ ENROLLMENT_CA_CERT_PEM: ca.env.ENROLLMENT_CA_CERT_PEM })).rejects.toBeInstanceOf(
      CaUnprovisionedError,
    );
  });

  it("rejects a request that is not valid PKCS#10", async () => {
    const authority = await loadEnrollmentCa(ca.env);
    await expect(authority.signCertificateRequest("-----BEGIN CERTIFICATE REQUEST-----\nnonsense\n-----END CERTIFICATE REQUEST-----", "agent-x", 30)).rejects.toBeInstanceOf(
      CsrInvalidError,
    );
  });
});
