import "reflect-metadata";
import { describe, it, expect, beforeAll } from "vitest";
import * as x509 from "@peculiar/x509";
import { loadEnrollmentCa, enrollmentCaMaterial, CaUnprovisionedError, CsrInvalidError } from "@/lib/enrollment/ca";

const algorithm: EcKeyGenParams = { name: "ECDSA", namedCurve: "P-256" };
const signing: EcdsaParams = { name: "ECDSA", hash: "SHA-256" };

/** A throwaway CA, as `scripts/generate-dev-certs.sh` makes for the lab, but in memory. */
async function devCa(): Promise<{ env: Record<string, string>; certificate: x509.X509Certificate }> {
  x509.cryptoProvider.set(globalThis.crypto);
  const keys = (await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"])) as CryptoKeyPair;
  const certificate = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: "01",
    name: "CN=Synthaea Enrollment CA,O=Synthaea",
    notBefore: new Date(),
    notAfter: new Date(Date.now() + 3650 * 864e5),
    signingAlgorithm: signing,
    keys,
    extensions: [new x509.BasicConstraintsExtension(true, undefined, true)],
  });
  const keyPkcs8 = await crypto.subtle.exportKey("pkcs8", keys.privateKey);
  const env = {
    ENROLLMENT_CA_CERT_PEM: certificate.toString("pem"),
    ENROLLMENT_CA_KEY_PEM: x509.PemConverter.encode(keyPkcs8, "PRIVATE KEY"),
  };
  return { env, certificate };
}

/** A CSR, as the agent's rcgen produces at enrolment: an ECDSA keypair signing its own request. */
async function agentCsr(subject = "CN=unenrolled"): Promise<string> {
  const keys = (await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"])) as CryptoKeyPair;
  const csr = await x509.Pkcs10CertificateRequestGenerator.create({ name: subject, keys, signingAlgorithm: signing });
  return csr.toString("pem");
}

describe("enrollment CA", () => {
  let ca: Awaited<ReturnType<typeof devCa>>;

  beforeAll(async () => {
    ca = await devCa();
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
