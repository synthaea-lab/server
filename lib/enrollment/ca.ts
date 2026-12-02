// reflect-metadata patches the global Reflect with the metadata API that tsyringe (a transitive
// dependency of @peculiar/x509) needs; it must be imported before @peculiar/x509 loads.
import "reflect-metadata";
import * as x509 from "@peculiar/x509";
import { enrollmentCaCertificatePem, enrollmentCaPrivateKeyPem, type Environment } from "@/lib/env";

/**
 * The certificate authority that signs agent certificates. The server holds one per deployment and
 * signs a certificate-signing request the agent presents at enrolment, choosing the subject itself
 * (the agent never names its own identity). The agent's TLS client (rustls) is strict, so an issued
 * certificate is X.509 v3 with `clientAuth` extended key usage, `digitalSignature` key usage, and a
 * single `CN` subject — the enrollment id the server assigned.
 *
 * The CA is ECDSA P-256, matching the keypair the agent generates with rcgen, so one signature
 * algorithm (`ECDSA` with `SHA-256`) covers both sides.
 */

x509.cryptoProvider.set(globalThis.crypto);

const SIGNING_ALGORITHM: EcdsaParams = { name: "ECDSA", hash: "SHA-256" };
const KEY_ALGORITHM: EcKeyImportParams = { name: "ECDSA", namedCurve: "P-256" };

/** The CA key or certificate is not configured: the server cannot issue, and fails closed. */
export class CaUnprovisionedError extends Error {}

/** The certificate-signing request is malformed or its self-signature does not verify. */
export class CsrInvalidError extends Error {}

/** A certificate the CA issued, and the facts about it the agents row records. */
export type IssuedCertificate = {
  /** The signed certificate, PEM-encoded, for the agent to write beside its key. */
  certificatePem: string;
  /** The certificate serial, hex, unique per CA. */
  serialHex: string;
  /** The SHA-256 of the certificate's DER, hex: its fingerprint, for matching and revocation. */
  fingerprintSha256: string;
  /** When the certificate expires. */
  notAfter: Date;
};

export interface EnrollmentCa {
  /**
   * Verifies `csrPem` and issues a certificate whose subject is `enrollmentId`, valid for
   * `validityDays`. Throws {@link CsrInvalidError} when the request does not verify.
   */
  signCertificateRequest(csrPem: string, enrollmentId: string, validityDays: number): Promise<IssuedCertificate>;
}

/** The CA certificate and key PEMs, read from the environment. `undefined` when either is unset. */
export function enrollmentCaMaterial(env: Environment): { certificatePem: string; privateKeyPem: string } | undefined {
  const certificatePem = enrollmentCaCertificatePem(env);
  const privateKeyPem = enrollmentCaPrivateKeyPem(env);
  if (certificatePem === undefined || privateKeyPem === undefined) return undefined;
  return { certificatePem, privateKeyPem };
}

/**
 * Loads the deployment's enrollment CA from the environment. Throws {@link CaUnprovisionedError}
 * when the CA certificate or key is not configured — a production server with no CA issues nothing,
 * exactly as an unprovisioned response-policy signer arms nothing.
 */
export async function loadEnrollmentCa(env: Environment): Promise<EnrollmentCa> {
  const material = enrollmentCaMaterial(env);
  if (material === undefined) {
    throw new CaUnprovisionedError(
      "ENROLLMENT_CA_CERT_PEM and ENROLLMENT_CA_KEY_PEM must both be set to issue agent certificates",
    );
  }
  const caCertificate = new x509.X509Certificate(material.certificatePem);
  const caPrivateKey = await globalThis.crypto.subtle.importKey(
    "pkcs8",
    pemToDer(material.privateKeyPem, "PRIVATE KEY"),
    KEY_ALGORITHM,
    false,
    ["sign"],
  );
  return new PeculiarEnrollmentCa(caCertificate, caPrivateKey);
}

class PeculiarEnrollmentCa implements EnrollmentCa {
  constructor(
    private readonly caCertificate: x509.X509Certificate,
    private readonly caPrivateKey: CryptoKey,
  ) {}

  async signCertificateRequest(csrPem: string, enrollmentId: string, validityDays: number): Promise<IssuedCertificate> {
    const request = await parseAndVerifyCsr(csrPem);
    const notBefore = new Date();
    const notAfter = new Date(notBefore.getTime() + validityDays * 24 * 60 * 60 * 1000);
    const certificate = await x509.X509CertificateGenerator.create({
      serialNumber: randomSerialHex(),
      subject: `CN=${enrollmentId},O=Synthaea,OU=Agents`,
      issuer: this.caCertificate.subject,
      notBefore,
      notAfter,
      signingKey: this.caPrivateKey,
      publicKey: request.publicKey,
      signingAlgorithm: SIGNING_ALGORITHM,
      extensions: [
        new x509.BasicConstraintsExtension(false, undefined, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
        new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.clientAuth], false),
      ],
    });
    return {
      certificatePem: certificate.toString("pem"),
      serialHex: certificate.serialNumber,
      fingerprintSha256: await fingerprintHex(certificate),
      notAfter,
    };
  }
}

/**
 * Parses a PKCS#10 PEM and verifies its self-signature: a CSR is signed by the key whose public
 * half it carries, so a valid signature proves the requester holds that private key. A parse
 * failure or a signature that does not verify is a {@link CsrInvalidError}.
 */
async function parseAndVerifyCsr(csrPem: string): Promise<x509.Pkcs10CertificateRequest> {
  let request: x509.Pkcs10CertificateRequest;
  try {
    request = new x509.Pkcs10CertificateRequest(csrPem);
  } catch (error) {
    throw new CsrInvalidError("the certificate-signing request is not valid PKCS#10 PEM", { cause: error });
  }
  if (!(await request.verify())) {
    throw new CsrInvalidError("the certificate-signing request self-signature does not verify");
  }
  return request;
}

async function fingerprintHex(certificate: x509.X509Certificate): Promise<string> {
  return toHex(await certificate.getThumbprint("SHA-256"));
}

function randomSerialHex(): string {
  return toHex(globalThis.crypto.getRandomValues(new Uint8Array(16)).buffer);
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function pemToDer(pem: string, label: string): ArrayBuffer {
  const base64 = pem
    .replace(new RegExp(`-----BEGIN ${label}-----`), "")
    .replace(new RegExp(`-----END ${label}-----`), "")
    .replace(/\s+/g, "");
  if (base64 === "") throw new CaUnprovisionedError(`the CA ${label.toLowerCase()} PEM is empty`);
  // A Node Buffer can be a window onto a larger shared pool, so slice to its own bytes: the raw
  // `.buffer` would hand importKey trailing pool bytes and fail to decode.
  const bytes = Buffer.from(base64, "base64");
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
