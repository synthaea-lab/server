import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { pgSchema, text } from "drizzle-orm/pg-core";
import { db } from "@/lib/db";
import { auditLogs, authMember, authUser, corpusSamples, corpusVersions } from "@/lib/db/schema";
import { cleanDatabase, createTestAgent, createTestTenant } from "../helpers/db";
import { createMtlsHeaders, createTenantHeaders } from "../helpers/http";
import { FINALIZE_STALE_AFTER_MS } from "@/lib/ingest/corpus";
import { POST as submit } from "@/app/api/corpus/submit/route";
import { POST as finalize } from "@/app/api/corpus/finalize/route";
import { GET as listVersions } from "@/app/api/corpus/versions/route";

// Characterization tests: they pin what the three corpus routes answer today, so the
// refactors that move their logic into `lib/` (SV-019, SV-020) and the auth change on
// `submit` start from an executable spec. Assertions marked "current behavior"
// pin answers those items are expected to change.

const PROXY_SECRET = "test-proxy-secret";
const PROXY = { "X-Proxy-Secret": PROXY_SECRET };

const sample = (timestamp: string, eventType = "exec", event: Record<string, unknown> = { pid: 1 }) => ({
  timestamp,
  eventType,
  event,
});

/**
 * Calls the submit route as the agent `enrollmentId` through the proxy, or with explicit
 * `headers` (which then carry the proxy secret only if the caller adds it).
 */
function submitReq(enrollmentId: string, body: unknown, headers?: Record<string, string>) {
  return submit(
    new NextRequest("http://localhost/api/corpus/submit", {
      method: "POST",
      headers: headers ?? { ...createMtlsHeaders(enrollmentId), ...PROXY },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
}

function finalizeReq(tenantId: string, userId: string, body: unknown) {
  return new NextRequest("http://localhost/api/corpus/finalize", {
    method: "POST",
    headers: createTenantHeaders(tenantId, userId),
    body: JSON.stringify(body),
  });
}

function versionsReq(query: string, headers: Record<string, string>) {
  return new NextRequest(`http://localhost/api/corpus/versions${query}`, { headers });
}

/** A tenant whose owner member has `role`, as `requireTenantAdmin` reads it. */
async function tenantWithMember(role: string) {
  const [user] = await db.insert(authUser).values({ id: randomUUID(), email: `${randomUUID()}@example.com`, name: "U" }).returning();
  const tenant = await createTestTenant(undefined, { userId: user.id });
  await db
    .update(authMember)
    .set({ role })
    .where(and(eq(authMember.organizationId, tenant.id), eq(authMember.userId, user.id)));
  return { tenantId: tenant.id, userId: user.id };
}

async function corpusVersion(tenantId: string, version: number, status = "collecting", sampleCount = 0) {
  const [created] = await db
    .insert(corpusVersions)
    .values({ tenantId, version, status, sampleCount, collectionStart: new Date() })
    .returning();
  return created;
}

/** The stored corpus version `where` selects (any one when absent); fails when there is none. */
async function storedVersion(where?: SQL) {
  const version = await db.query.corpusVersions.findFirst({ where });
  if (!version) throw new Error("no corpus version is stored");
  return version;
}

/** PostgreSQL's view of its backends, the two columns `waitForLockWait` reads. */
const pgStatActivity = pgSchema("pg_catalog").table("pg_stat_activity", {
  datname: text(),
  waitEventType: text("wait_event_type"),
});

/** Waits until a backend is blocked on a row lock, so a test knows the request reached it. */
async function waitForLockWait() {
  for (let i = 0; i < 200; i++) {
    const waiting = await db.$count(
      pgStatActivity,
      and(eq(pgStatActivity.datname, sql`current_database()`), eq(pgStatActivity.waitEventType, "Lock"))
    );
    if (waiting > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("no backend ever waited on a lock");
}

afterAll(async () => {
  await cleanDatabase();
});

describe("POST /api/corpus/submit", () => {
  beforeEach(async () => {
    process.env.NGINX_PROXY_SECRET = PROXY_SECRET;
    await cleanDatabase();
  });

  it("refuses a request whose client certificate was not verified with 401", async () => {
    const res = await submitReq("e1", {}, {
      ...PROXY,
      "X-Client-Cert-Verified": "FAILED",
      "X-Client-Cert-Subject": "CN=e1,O=synthaea",
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized - mTLS authentication required" });
  });

  it("refuses a verified certificate with no subject with 401", async () => {
    const res = await submitReq("e1", {}, { ...PROXY, "X-Client-Cert-Verified": "SUCCESS" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized - mTLS authentication required" });
  });

  it("refuses a subject with no CN with 400", async () => {
    const res = await submitReq("e1", {}, {
      ...PROXY,
      "X-Client-Cert-Verified": "SUCCESS",
      "X-Client-Cert-Subject": "O=synthaea",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid certificate subject" });
  });

  it("refuses an enrollment id with no agent with 403", async () => {
    const res = await submitReq("not-enrolled", { corpusVersion: 1, samples: [sample("2026-01-01T00:00:00Z")] });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Agent not enrolled" });
  });

  it("refuses an enrolled agent's certificate headers without the proxy secret with 403", async () => {
    // Certificate headers that did not come through nginx are spoofable: a caller reaching the
    // server port directly must not be able to submit as another tenant's agent.
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "e-noproxy");
    const headers = createMtlsHeaders("e-noproxy");

    const res = await submitReq("e-noproxy", { corpusVersion: 1, samples: [sample("2026-01-01T00:00:00Z")] }, headers);

    expect(res.status).toBe(403);
    expect(await db.$count(corpusSamples)).toBe(0);
  });

  it("refuses a wrong proxy secret with 403", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "e-badproxy");
    const headers = { ...createMtlsHeaders("e-badproxy"), "X-Proxy-Secret": "not-the-secret" };

    const res = await submitReq("e-badproxy", { corpusVersion: 1, samples: [sample("2026-01-01T00:00:00Z")] }, headers);

    expect(res.status).toBe(403);
    expect(await db.$count(corpusSamples)).toBe(0);
  });

  it("refuses an invalid body with 400 and the zod issues", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "e-bad");

    const res = await submitReq("e-bad", { corpusVersion: 1, samples: [] });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe("Invalid request");
    expect(body.details[0].path).toEqual(["samples"]);
    expect(await db.$count(corpusVersions)).toBe(0);
  });

  it("answers a malformed JSON body with 400, not 500 (SV-005)", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "e-json");

    const res = await submitReq("e-json", "{not json");

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Request body is not valid JSON" });
  });

  it("creates the version on first submit and stores every sample with its provenance", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id, "e-first");

    const res = await submitReq("e-first", {
      corpusVersion: 3,
      samples: [
        sample("2026-01-01T00:00:00Z", "exec", { pid: 1 }),
        sample("2026-01-01T00:00:01Z", "connect", { port: 443 }),
      ],
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "accepted",
      samplesAccepted: 2,
      corpusVersion: 3,
      totalSamples: 2,
    });
    const version = await storedVersion(and(eq(corpusVersions.tenantId, tenant.id), eq(corpusVersions.version, 3)));
    expect(version).toMatchObject({ status: "collecting", sampleCount: 2, collectionEnd: null });
    const samples = await db.query.corpusSamples.findMany({ orderBy: asc(corpusSamples.timestamp) });
    expect(samples.map((s) => [s.tenantId, s.corpusVersionId, s.agentId, s.eventType, s.event])).toEqual([
      [tenant.id, version.id, agent.id, "exec", { pid: 1 }],
      [tenant.id, version.id, agent.id, "connect", { port: 443 }],
    ]);
  });

  it("adds later submits to the same version and reports the running total", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "e-a");
    await createTestAgent(tenant.id, "e-b");

    await submitReq("e-a", { corpusVersion: 1, samples: [sample("2026-01-01T00:00:00Z")] });
    const res = await submitReq("e-b", {
      corpusVersion: 1,
      samples: [sample("2026-01-01T00:00:01Z"), sample("2026-01-01T00:00:02Z")],
    });

    expect((await res.json()).totalSamples).toBe(3);
    expect(await db.$count(corpusVersions)).toBe(1);
    expect((await storedVersion()).sampleCount).toBe(3);
  });

  it("keeps each tenant's version of the same number apart", async () => {
    const t1 = await createTestTenant();
    const t2 = await createTestTenant();
    await createTestAgent(t1.id, "e-t1");
    await createTestAgent(t2.id, "e-t2");

    await submitReq("e-t1", { corpusVersion: 1, samples: [sample("2026-01-01T00:00:00Z")] });
    const res = await submitReq("e-t2", { corpusVersion: 1, samples: [sample("2026-01-01T00:00:00Z")] });

    expect((await res.json()).totalSamples).toBe(1);
    const versions = await db.query.corpusVersions.findMany({ orderBy: asc(corpusVersions.tenantId) });
    expect(versions.map((v) => v.sampleCount)).toEqual([1, 1]);
    expect(new Set(versions.map((v) => v.tenantId))).toEqual(new Set([t1.id, t2.id]));
  });

  it("lets concurrent first submits of one version all succeed on a single row (SV-019)", async () => {
    // The find-or-create was a `findUnique` then a `create`: two submits that both saw no
    // version both created it, and the loser failed with P2002 (a 500).
    const tenant = await createTestTenant();
    const ids = Array.from({ length: 8 }, (_, i) => `e-race-${i}`);
    for (const id of ids) await createTestAgent(tenant.id, id);

    const responses = await Promise.all(
      ids.map((id, i) =>
        submitReq(id, { corpusVersion: 7, samples: [sample(`2026-01-01T00:00:0${i}Z`)] })
      )
    );

    expect(responses.map((r) => r.status)).toEqual(ids.map(() => 200));
    expect(await db.$count(corpusVersions)).toBe(1);
    expect((await storedVersion()).sampleCount).toBe(8);
    expect(await db.$count(corpusSamples)).toBe(8);
  });

  it("refuses a submit that waits on a finalize, rolls its samples back and leaves the count alone (SV-019)", async () => {
    // The status was read, then checked, then the samples were inserted, as separate
    // statements: a finalize that committed in between left samples in a finalized version.
    // Here a transaction holds the version row with a lock-only `FOR NO KEY UPDATE` (what the
    // guarded update of a finalize or another submit takes). It must be lock-only: a real
    // `UPDATE` makes the `INSERT ... ON CONFLICT` of the submit's first statement wait for
    // the commit, the submit then reads `finalizing` at its pre-check and never inserts a
    // sample, so the rollback is not reached. A lock-only holder is compatible with the
    // sample insert (`FOR KEY SHARE`) and blocks only the guarded count update: the submit
    // inserts, parks there, the holder sets `finalizing` and commits, the submit's `WHERE`
    // matches nothing and it must roll its samples back.
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "e-toctou");
    const version = await corpusVersion(tenant.id, 1);

    let submitted: Promise<Response> | undefined;
    await db.transaction(async (tx) => {
      await tx.select({ id: corpusVersions.id }).from(corpusVersions).where(eq(corpusVersions.id, version.id)).for("no key update");
      submitted = submitReq("e-toctou", { corpusVersion: 1, samples: [sample("2026-01-01T00:00:00Z")] });
      await waitForLockWait();
      // Same transaction as the lock: this write does not wait on it.
      await tx.update(corpusVersions).set({ status: "finalizing" }).where(eq(corpusVersions.id, version.id));
    });

    const res = await submitted!;
    expect(res.status).toBe(409);
    expect(await db.$count(corpusSamples)).toBe(0);
    expect((await storedVersion(eq(corpusVersions.id, version.id))).sampleCount).toBe(0);
  });

  it("refuses samples for a version that is no longer collecting with 409", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "e-late");
    await corpusVersion(tenant.id, 1, "finalized", 5);

    const res = await submitReq("e-late", { corpusVersion: 1, samples: [sample("2026-01-01T00:00:00Z")] });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Corpus version is finalized",
      message: "Version 1 is no longer accepting samples (status: finalized)",
    });
    expect(await db.$count(corpusSamples)).toBe(0);
  });
});

describe("POST /api/corpus/finalize", () => {
  let originalCwd: string;
  let workDir: string;

  beforeEach(async () => {
    await cleanDatabase();
    // The route writes the export under `process.cwd()/storage`.
    originalCwd = process.cwd();
    workDir = await mkdtemp(path.join(tmpdir(), "corpus-finalize-"));
    process.chdir(workDir);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
    await rm(workDir, { recursive: true, force: true });
  });

  it("refuses a caller with no tenant context with 401", async () => {
    const res = await finalize(
      new NextRequest("http://localhost/api/corpus/finalize", { method: "POST", body: "{}" })
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
  });

  it("refuses a plain member with 403", async () => {
    const { tenantId, userId } = await tenantWithMember("member");
    await corpusVersion(tenantId, 1);

    const res = await finalize(finalizeReq(tenantId, userId, { version: 1 }));

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Admin role required" });
    expect((await storedVersion()).status).toBe("collecting");
  });

  it("refuses an invalid body with 400", async () => {
    const { tenantId, userId } = await tenantWithMember("admin");

    const res = await finalize(finalizeReq(tenantId, userId, { version: 0 }));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe("Invalid request");
    expect(body.details[0].path).toEqual(["version"]);
  });

  it("answers a malformed JSON body with 400, not 500 (SV-005)", async () => {
    const { tenantId, userId } = await tenantWithMember("admin");
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await finalize(
      new NextRequest("http://localhost/api/corpus/finalize", {
        method: "POST",
        headers: createTenantHeaders(tenantId, userId),
        body: "{not json",
      })
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Request body is not valid JSON" });
  });

  it("answers 404 for a version the tenant does not have, including another tenant's", async () => {
    const { tenantId, userId } = await tenantWithMember("admin");
    const other = await createTestTenant();
    await corpusVersion(other.id, 1);

    const res = await finalize(finalizeReq(tenantId, userId, { version: 1 }));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Corpus version not found" });
    expect((await storedVersion()).status).toBe("collecting");
  });

  it("refuses a version that is not collecting with 409", async () => {
    const { tenantId, userId } = await tenantWithMember("owner");
    await corpusVersion(tenantId, 2, "archived");

    const res = await finalize(finalizeReq(tenantId, userId, { version: 2 }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Corpus already finalized",
      message: "Version 2 is already in status: archived",
    });
  });

  it("exports the samples as JSONL in timestamp order, records the hash and audits the finalize", async () => {
    const { tenantId, userId } = await tenantWithMember("admin");
    const agent = await createTestAgent(tenantId, "e-fin");
    const version = await corpusVersion(tenantId, 1, "collecting", 2);
    await db.insert(corpusSamples).values([
      { tenantId, corpusVersionId: version.id, agentId: agent.id, timestamp: new Date("2026-01-01T00:00:02Z"), eventType: "connect", event: { port: 443 } },
      { tenantId, corpusVersionId: version.id, agentId: agent.id, timestamp: new Date("2026-01-01T00:00:01Z"), eventType: "exec", event: { pid: 7 } },
    ]);

    const res = await finalize(finalizeReq(tenantId, userId, { version: 1 }));
    const body = await res.json();

    const exportUrl = `/storage/corpus/${tenantId}/corpus-v1.jsonl`;
    const written = await readFile(path.join(workDir, "storage", "corpus", tenantId, "corpus-v1.jsonl"), "utf-8");
    expect(written).toBe(
      [
        JSON.stringify({ timestamp: "2026-01-01T00:00:01.000Z", event_type: "exec", event: { pid: 7 }, agent_id: agent.id }),
        JSON.stringify({ timestamp: "2026-01-01T00:00:02.000Z", event_type: "connect", event: { port: 443 }, agent_id: agent.id }),
      ].join("\n") + "\n"
    );
    const sha256 = createHash("sha256").update(written).digest("hex");

    expect(res.status).toBe(200);
    expect(body).toEqual({ status: "finalized", version: 1, sampleCount: 2, exportUrl, exportSha256: sha256 });

    const stored = await storedVersion(eq(corpusVersions.id, version.id));
    expect(stored).toMatchObject({ status: "finalized", exportUrl, exportSha256: sha256 });
    expect(stored.collectionEnd).toBeInstanceOf(Date);

    const audit = await db.query.auditLogs.findMany({
      where: and(eq(auditLogs.tenantId, tenantId), eq(auditLogs.action, "corpus.version.finalize")),
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      userId,
      action: "corpus.version.finalize",
      resource: `corpus_versions/${version.id}`,
      details: { version: 1, sampleCount: 2, exportUrl, exportSha256: sha256 },
    });
  });

  it("exports a batch whose submit is committing when the finalize starts (SV-019)", async () => {
    // Finalize used to export, then set `finalized`, with no lock: a batch committed in
    // between was counted in `sampleCount` but missing from the JSONL and its hash. Now the
    // finalize claims the row first, so it waits for the committing batch and exports it.
    const { tenantId, userId } = await tenantWithMember("admin");
    const agent = await createTestAgent(tenantId, "e-fin-race");
    const version = await corpusVersion(tenantId, 1);

    let finalized: Promise<Response> | undefined;
    await db.transaction(async (tx) => {
      await tx
        .insert(corpusSamples)
        .values({ tenantId, corpusVersionId: version.id, agentId: agent.id, timestamp: new Date("2026-01-01T00:00:00Z"), eventType: "exec", event: { pid: 1 } });
      await tx
        .update(corpusVersions)
        .set({ sampleCount: sql<number>`${corpusVersions.sampleCount} + 1` })
        .where(eq(corpusVersions.id, version.id));
      finalized = finalize(finalizeReq(tenantId, userId, { version: 1 }));
      await waitForLockWait();
    });

    const res = await finalized!;
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.sampleCount).toBe(1);
    const written = await readFile(path.join(workDir, "storage", "corpus", tenantId, "corpus-v1.jsonl"), "utf-8");
    expect(written.split("\n").filter(Boolean)).toHaveLength(1);
    expect(body.exportSha256).toBe(createHash("sha256").update(written).digest("hex"));
  });

  it("refuses a submit while the version is being finalized", async () => {
    const tenant = await createTestTenant();
    await createTestAgent(tenant.id, "e-finalizing");
    await corpusVersion(tenant.id, 1, "finalizing");

    const res = await submitReq("e-finalizing", { corpusVersion: 1, samples: [sample("2026-01-01T00:00:00Z")] });

    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("Corpus version is being finalized");
    expect(await db.$count(corpusSamples)).toBe(0);
  });

  it("reopens the version when the export fails, and a retry finalizes it", async () => {
    const { tenantId, userId } = await tenantWithMember("admin");
    const version = await corpusVersion(tenantId, 1);
    // A regular file where the export directory must go makes `mkdir` throw.
    await mkdir(path.join(workDir, "storage", "corpus"), { recursive: true });
    await writeFile(path.join(workDir, "storage", "corpus", tenantId), "not a directory");
    vi.spyOn(console, "error").mockImplementation(() => {});

    const failed = await finalize(finalizeReq(tenantId, userId, { version: 1 }));

    expect(failed.status).toBe(500);
    expect(await storedVersion(eq(corpusVersions.id, version.id))).toMatchObject({
      status: "collecting",
      finalizingSince: null,
    });

    await rm(path.join(workDir, "storage", "corpus", tenantId));
    const retried = await finalize(finalizeReq(tenantId, userId, { version: 1 }));
    expect(retried.status).toBe(200);
    expect((await storedVersion(eq(corpusVersions.id, version.id))).status).toBe("finalized");
  });

  it("refuses a finalize while another one holds a recent claim, with 409", async () => {
    const { tenantId, userId } = await tenantWithMember("admin");
    const version = await corpusVersion(tenantId, 1, "finalizing");
    await db.update(corpusVersions).set({ finalizingSince: new Date() }).where(eq(corpusVersions.id, version.id));

    const res = await finalize(finalizeReq(tenantId, userId, { version: 1 }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Corpus finalize in progress",
      message: "Version 1 is already in status: finalizing",
    });
    expect((await storedVersion(eq(corpusVersions.id, version.id))).status).toBe("finalizing");
  });

  it("takes over a stale finalizing claim, so a crashed finalize is not stuck for good", async () => {
    const { tenantId, userId } = await tenantWithMember("admin");
    const agent = await createTestAgent(tenantId, "e-stale");
    const version = await corpusVersion(tenantId, 1, "finalizing", 1);
    await db
      .update(corpusVersions)
      .set({ finalizingSince: new Date(Date.now() - FINALIZE_STALE_AFTER_MS - 60_000) })
      .where(eq(corpusVersions.id, version.id));
    await db.insert(corpusSamples).values({ tenantId, corpusVersionId: version.id, agentId: agent.id, timestamp: new Date("2026-01-01T00:00:00Z"), eventType: "exec", event: { pid: 1 } });

    const res = await finalize(finalizeReq(tenantId, userId, { version: 1 }));

    expect(res.status).toBe(200);
    expect((await res.json()).sampleCount).toBe(1);
    expect(await storedVersion(eq(corpusVersions.id, version.id))).toMatchObject({
      status: "finalized",
      finalizingSince: null,
    });
  });

  it("reports the stored sample count, not the number of exported rows", async () => {
    const { tenantId, userId } = await tenantWithMember("admin");
    await corpusVersion(tenantId, 1, "collecting", 9);

    const res = await finalize(finalizeReq(tenantId, userId, { version: 1 }));
    const body = await res.json();

    // An empty export is a single newline.
    const written = await readFile(path.join(workDir, "storage", "corpus", tenantId, "corpus-v1.jsonl"), "utf-8");
    expect(written).toBe("\n");
    expect(body.sampleCount).toBe(9);
    expect(body.exportSha256).toBe(createHash("sha256").update("\n").digest("hex"));
  });
});

describe("GET /api/corpus/versions", () => {
  beforeEach(cleanDatabase);

  it("lists only the caller's tenant's versions, newest version first, with the public fields", async () => {
    const tenant = await createTestTenant();
    const other = await createTestTenant();
    await corpusVersion(tenant.id, 1, "finalized", 4);
    await corpusVersion(tenant.id, 2, "collecting", 1);
    await corpusVersion(other.id, 3);

    const res = await listVersions(versionsReq("", createTenantHeaders(tenant.id)));
    const { versions } = await res.json();

    expect(res.status).toBe(200);
    expect(versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect(Object.keys(versions[0]).sort()).toEqual(
      ["collectionEnd", "collectionStart", "createdAt", "exportSha256", "exportUrl", "id", "sampleCount", "status", "version"]
    );
  });

  it("filters by status and honours limit", async () => {
    const tenant = await createTestTenant();
    await corpusVersion(tenant.id, 1, "finalized");
    await corpusVersion(tenant.id, 2, "finalized");
    await corpusVersion(tenant.id, 3, "collecting");

    const byStatus = await (await listVersions(versionsReq("?status=finalized", createTenantHeaders(tenant.id)))).json();
    const limited = await (await listVersions(versionsReq("?limit=1", createTenantHeaders(tenant.id)))).json();

    expect(byStatus.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect(limited.versions.map((v: { version: number }) => v.version)).toEqual([3]);
  });

  it("answers an unknown status filter with an empty list", async () => {
    const tenant = await createTestTenant();
    await corpusVersion(tenant.id, 1);

    const res = await listVersions(versionsReq("?status=nope", createTenantHeaders(tenant.id)));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ versions: [] });
  });

  it("answers a non-numeric limit with the default-sized list, not a 500 (SV-016)", async () => {
    const tenant = await createTestTenant();

    const res = await listVersions(versionsReq("?limit=abc", createTenantHeaders(tenant.id)));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ versions: [] });
  });

  it("answers a caller with no tenant context with 401 (SV-004)", async () => {
    const res = await listVersions(versionsReq("", {}));

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Authentication required" });
  });
});
