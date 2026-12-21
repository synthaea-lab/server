import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { cleanDatabase, createTestMember } from "../helpers/db";
import { agentRequest } from "../helpers/requests";
import { devEnrollmentCa, agentCsr } from "../helpers/enrollment-crypto";
import { mintEnrollmentToken, consumeEnrollmentToken } from "@/lib/enrollment/tokens";
import { POST as enroll } from "@/app/api/v1/enroll/route";
import { POST as renew } from "@/app/api/v1/enroll/renew/route";
import { db } from "@/lib/db";
import { agents, auditLogs } from "@/lib/db/schema";

const PROXY_SECRET = "test-proxy-secret";

/** A bootstrap-enrol request: the proxy secret but no client certificate, as a host with no cert sends. */
function enrollRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/v1/enroll", {
    method: "POST",
    headers: { "X-Proxy-Secret": PROXY_SECRET, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function storedAgent(id: string) {
  const agent = await db.query.agents.findFirst({ where: eq(agents.id, id) });
  if (!agent) throw new Error(`no agent ${id}`);
  return agent;
}

async function mintToken(admin: { tenantId: string; userId: string }, overrides: Record<string, unknown> = {}) {
  const minted = await mintEnrollmentToken(db, {
    tenantId: admin.tenantId,
    userId: admin.userId,
    ring: "prod",
    maxUses: 1,
    ttlSeconds: 3600,
    ...overrides,
  });
  return minted.token;
}

describe("POST /api/v1/enroll (real database)", () => {
  let ca: Awaited<ReturnType<typeof devEnrollmentCa>>;

  beforeAll(async () => {
    process.env.NGINX_PROXY_SECRET = PROXY_SECRET;
    ca = await devEnrollmentCa();
    process.env.ENROLLMENT_CA_CERT_PEM = ca.env.ENROLLMENT_CA_CERT_PEM;
    process.env.ENROLLMENT_CA_KEY_PEM = ca.env.ENROLLMENT_CA_KEY_PEM;
  });

  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
  });

  it("enrolls a host: issues a certificate the host did not name, records it, and spends a token use", async () => {
    const admin = await createTestMember("admin");
    const token = await mintToken(admin, { ring: "canary", maxUses: 2 });

    const res = await enroll(enrollRequest({ token, csr: await agentCsr("CN=whatever-the-host-asked"), hostname: "vm-01", version: "0.1.0" }));

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({ status: "enrolled", ring: "canary", tenantId: admin.tenantId });
    expect(body.enrollmentId).toMatch(/^agent-[0-9a-f]{32}$/);
    expect(body.certificatePem).toContain("BEGIN CERTIFICATE");
    expect(body.caCertificatePem).toBe(ca.env.ENROLLMENT_CA_CERT_PEM);

    const agent = await storedAgent(body.agentId);
    expect(agent).toMatchObject({ tenantId: admin.tenantId, enrollmentId: body.enrollmentId, ring: "canary", hostname: "vm-01", certStatus: "active" });
    expect(agent.lastSeen).toBeNull(); // enrolling is not a heartbeat
    expect(agent.certFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(agent.certNotAfter).toBeInstanceOf(Date);

    const audit = await db.query.auditLogs.findMany({
      where: and(eq(auditLogs.tenantId, admin.tenantId), eq(auditLogs.action, "enrollment.self")),
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ userId: "system", resource: `agents/${agent.id}` });

    // The token had two uses; one was spent, so a second host could still enrol.
    await expect(consumeEnrollmentToken(db, token)).resolves.toEqual({ tenantId: admin.tenantId, ring: "canary" });
  });

  it("rejects a bad token with 401 and enrolls no agent", async () => {
    await createTestMember("admin");

    const res = await enroll(enrollRequest({ token: "synenr_not-real", csr: await agentCsr() }));

    expect(res.status).toBe(401);
    expect(await db.query.agents.findMany()).toHaveLength(0);
  });

  it("rejects a malformed CSR with 400 after the token is already spent", async () => {
    const admin = await createTestMember("admin");
    const token = await mintToken(admin);

    const res = await enroll(enrollRequest({ token, csr: "-----BEGIN CERTIFICATE REQUEST-----\nnonsense\n-----END CERTIFICATE REQUEST-----" }));

    expect(res.status).toBe(400);
    expect(await db.query.agents.findMany()).toHaveLength(0);
  });

  it("refuses the proxy-secret-less caller with 403", async () => {
    const admin = await createTestMember("admin");
    const token = await mintToken(admin);
    const req = new NextRequest("http://localhost/api/v1/enroll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, csr: await agentCsr() }),
    });

    expect((await enroll(req)).status).toBe(403);
  });

  it("answers 503 without spending a token use when no CA is provisioned", async () => {
    const admin = await createTestMember("admin");
    const token = await mintToken(admin);
    const savedCert = process.env.ENROLLMENT_CA_CERT_PEM;
    const savedKey = process.env.ENROLLMENT_CA_KEY_PEM;
    delete process.env.ENROLLMENT_CA_CERT_PEM;
    delete process.env.ENROLLMENT_CA_KEY_PEM;
    try {
      const res = await enroll(enrollRequest({ token, csr: await agentCsr() }));
      expect(res.status).toBe(503);
      // The use was not spent: the token still enrols a host once the CA is back.
      await expect(consumeEnrollmentToken(db, token)).resolves.toEqual({ tenantId: admin.tenantId, ring: "prod" });
    } finally {
      process.env.ENROLLMENT_CA_CERT_PEM = savedCert;
      process.env.ENROLLMENT_CA_KEY_PEM = savedKey;
    }
  });

  it("renews an enrolled host's certificate, keeping its id and updating the stored fingerprint", async () => {
    const admin = await createTestMember("admin");
    const token = await mintToken(admin);
    const enrolled = await (await enroll(enrollRequest({ token, csr: await agentCsr() }))).json();
    const before = await storedAgent(enrolled.agentId);

    const res = await renew(agentRequest("/api/v1/enroll/renew", enrolled.enrollmentId, { method: "POST", body: { csr: await agentCsr() } }));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("renewed");
    expect(body.certificatePem).toContain("BEGIN CERTIFICATE");
    const after = await storedAgent(enrolled.agentId);
    expect(after.enrollmentId).toBe(before.enrollmentId);
    expect(after.certFingerprint).not.toBe(before.certFingerprint);

    const audit = await db.query.auditLogs.findMany({
      where: and(eq(auditLogs.tenantId, admin.tenantId), eq(auditLogs.action, "enrollment.renew")),
    });
    expect(audit).toHaveLength(1);
  });

  it("refuses to renew for a host whose certificate names no enrolled agent", async () => {
    await createTestMember("admin");

    const res = await renew(agentRequest("/api/v1/enroll/renew", "agent-nonexistent", { method: "POST", body: { csr: await agentCsr() } }));

    expect(res.status).toBe(403);
  });
});
