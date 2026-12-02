import "reflect-metadata";
import * as x509 from "@peculiar/x509";

/**
 * In-memory enrollment-crypto builders shared by the CA unit test and the enroll-route integration
 * test. They stand in for `scripts/generate-dev-certs.sh` (the CA) and the agent's rcgen (the CSR),
 * so a test can exercise the real issuance path without a key on disk.
 */

const KEY_ALGORITHM: EcKeyGenParams = { name: "ECDSA", namedCurve: "P-256" };
const SIGNING_ALGORITHM: EcdsaParams = { name: "ECDSA", hash: "SHA-256" };

/** A throwaway ECDSA P-256 CA, with its certificate and key exported as the env PEMs the server reads. */
export async function devEnrollmentCa(): Promise<{
  env: { ENROLLMENT_CA_CERT_PEM: string; ENROLLMENT_CA_KEY_PEM: string };
  certificate: x509.X509Certificate;
}> {
  x509.cryptoProvider.set(globalThis.crypto);
  const keys = (await crypto.subtle.generateKey(KEY_ALGORITHM, true, ["sign", "verify"])) as CryptoKeyPair;
  const certificate = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: "01",
    name: "CN=Synthaea Enrollment CA,O=Synthaea",
    notBefore: new Date(),
    notAfter: new Date(Date.now() + 3650 * 864e5),
    signingAlgorithm: SIGNING_ALGORITHM,
    keys,
    extensions: [new x509.BasicConstraintsExtension(true, undefined, true)],
  });
  const keyPkcs8 = await crypto.subtle.exportKey("pkcs8", keys.privateKey);
  return {
    env: {
      ENROLLMENT_CA_CERT_PEM: certificate.toString("pem"),
      ENROLLMENT_CA_KEY_PEM: x509.PemConverter.encode(keyPkcs8, "PRIVATE KEY"),
    },
    certificate,
  };
}

/** A PKCS#10 CSR, as the agent's rcgen produces at enrolment: an ECDSA keypair signing its own request. */
export async function agentCsr(subject = "CN=unenrolled"): Promise<string> {
  x509.cryptoProvider.set(globalThis.crypto);
  const keys = (await crypto.subtle.generateKey(KEY_ALGORITHM, true, ["sign", "verify"])) as CryptoKeyPair;
  const csr = await x509.Pkcs10CertificateRequestGenerator.create({ name: subject, keys, signingAlgorithm: SIGNING_ALGORITHM });
  return csr.toString("pem");
}
