import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { createHash } from "crypto";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { db } from "@/lib/db";
import { auditLogs, authMember, binaryReleases } from "@/lib/db/schema";
import { cleanDatabase, createTestAgent, createTestMember } from "../helpers/db";

// Race injection: while `hideNewestRelease` is set, the next read of a ring's newest release finds
// none, as a read made just before a concurrent publish landed would.
const race = vi.hoisted(() => ({ hideNewestRelease: false }));
vi.mock("@/lib/content/release-store", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/content/release-store")>();
  return {
    ...real,
    newestRelease: (...args: Parameters<typeof real.newestRelease>) => {
      if (!race.hideNewestRelease) return real.newestRelease(...args);
      race.hideNewestRelease = false;
      return Promise.resolve(undefined);
    },
  };
});

import { GET as getManifest } from "@/app/api/release/manifest/route";
import { GET as getArtifact } from "@/app/api/release/artifact/route";
import { GET as listReleases, POST as publish } from "@/app/api/release/route";

const SECRET = "test-proxy-secret";
const ENROLLMENT = "agent-1";
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

const AGENT_BYTES = Buffer.from("#!/bin/sh\necho agent v2\n");
const WATCHDOG_BYTES = Buffer.from("#!/bin/sh\necho watchdog v2\n");
const MANIFEST_URL = "storage://manifests/release-canary_0-v2.json";

function manifestJson(overrides: Record<string, unknown> = {}) {
  return Buffer.from(
    JSON.stringify({
      schema_version: 1,
      release_version: 2,
      entries: { agent: sha(AGENT_BYTES), watchdog: sha(WATCHDOG_BYTES) },
      signature: "00",
      ...overrides,
    })
  );
}

function agentHeaders(extra: Record<string, string> = {}) {
  return {
    "X-Proxy-Secret": SECRET,
    "X-Client-Cert-Verified": "SUCCESS",
    "X-Client-Cert-Subject": `CN=${ENROLLMENT},O=synthaea`,
    ...extra,
  };
}

let originalCwd: string;
let sandbox: string;
let caller: { tenantId: string; userId: string };

/** A binary release row of the caller's tenant pointing at `manifest`. */
async function insertRelease(manifest: Buffer, overrides: Partial<{ tenantId: string; ring: string; releaseVersion: number; status: string }> = {}) {
  const [release] = await db
    .insert(binaryReleases)
    .values({
      tenantId: caller.tenantId,
      ring: "canary_0",
      releaseVersion: 2,
      manifestUrl: MANIFEST_URL,
      manifestSha256: sha(manifest),
      status: "active",
      releasedAt: new Date(),
      ...overrides,
    })
    .returning();
  return release;
}

function store(manifest: Buffer, artifacts: Record<string, Buffer> = { agent: AGENT_BYTES, watchdog: WATCHDOG_BYTES }) {
  writeFileSync(join(sandbox, "storage", "manifests", "release-canary_0-v2.json"), manifest);
  for (const [name, bytes] of Object.entries(artifacts)) {
    writeFileSync(join(sandbox, "storage", "releases", "v2", name), bytes);
  }
}

/** Sets the caller's role in its own tenant. */
async function callerRole(role: string) {
  await db
    .update(authMember)
    .set({ role })
    .where(and(eq(authMember.organizationId, caller.tenantId), eq(authMember.userId, caller.userId)));
}

beforeEach(async () => {
  await cleanDatabase();
  process.env.NGINX_PROXY_SECRET = SECRET;
  originalCwd = process.cwd();
  sandbox = join(originalCwd, ".test-sandbox-release-routes");
  mkdirSync(join(sandbox, "storage", "manifests"), { recursive: true });
  mkdirSync(join(sandbox, "storage", "releases", "v2"), { recursive: true });
  process.chdir(sandbox);
  // Publishing is admin-only (#837); the caller is the tenant's owner unless a test says otherwise.
  caller = await createTestMember("owner");
  await createTestAgent(caller.tenantId, ENROLLMENT, { ring: "canary_0" });
  // provisionTenant's own `tenant.create` row is not what these tests count.
  await db.delete(auditLogs);
  race.hideNewestRelease = false;
});

afterEach(() => {
  process.chdir(originalCwd);
  rmSync(sandbox, { recursive: true, force: true });
});

afterAll(async () => {
  await cleanDatabase();
});

function manifestRequest(headers: Record<string, string> = agentHeaders()) {
  return new NextRequest("http://localhost/api/release/manifest", { headers });
}

function artifactRequest(query: string, headers: Record<string, string> = agentHeaders()) {
  return new NextRequest(`http://localhost/api/release/artifact?${query}`, { headers });
}

describe("agent authentication (both agent routes)", () => {
  it.each([
    ["manifest", () => getManifest(manifestRequest(agentHeaders({ "X-Proxy-Secret": "wrong" })))],
    ["artifact", () => getArtifact(artifactRequest("release_version=2&path=agent", agentHeaders({ "X-Proxy-Secret": "wrong" })))],
  ])("%s: a request that did not come through the proxy is forbidden", async (_n, call) => {
    // Without this, anyone reaching the app directly could forge the mTLS headers.
    const manifest = manifestJson();
    store(manifest);
    await insertRelease(manifest);
    const res = await call();
    expect(res.status).toBe(403);
    expect(res.headers.get("X-Content-SHA256")).toBeNull();
  });

  it("without a verified client certificate the request is unauthorized", async () => {
    const res = await getManifest(manifestRequest(agentHeaders({ "X-Client-Cert-Verified": "NONE" })));
    expect(res.status).toBe(401);
  });

  it("an unenrolled agent is forbidden", async () => {
    expect((await getManifest(manifestRequest(agentHeaders({ "X-Client-Cert-Subject": "CN=agent-unknown,O=synthaea" })))).status).toBe(403);
  });
});

describe("GET /api/release/manifest", () => {
  it("serves the latest active release of the agent's own ring", async () => {
    const manifest = manifestJson();
    store(manifest);
    const other = manifestJson({ release_version: 1 });
    await insertRelease(other, { releaseVersion: 1 });
    await insertRelease(manifest);
    // Neither a newer halted release, another ring's nor another tenant's is the one offered.
    await insertRelease(manifestJson({ release_version: 3 }), { releaseVersion: 3, status: "halted" });
    await insertRelease(manifestJson({ release_version: 9 }), { releaseVersion: 9, ring: "prod" });
    const otherTenant = await createTestMember();
    await insertRelease(manifestJson({ release_version: 8 }), { releaseVersion: 8, tenantId: otherTenant.tenantId });

    const res = await getManifest(manifestRequest());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(JSON.parse(manifest.toString()));
  });

  it("is 404 when the ring has no active release", async () => {
    expect((await getManifest(manifestRequest())).status).toBe(404);
  });

  it("refuses to serve a manifest whose bytes no longer hash to the stored value", async () => {
    const manifest = manifestJson();
    store(manifestJson({ signature: "tampered" }));
    await insertRelease(manifest);
    expect((await getManifest(manifestRequest())).status).toBe(502);
  });

  it("refuses a manifest whose own release_version disagrees with its row", async () => {
    const manifest = manifestJson({ release_version: 9 });
    store(manifest);
    await insertRelease(manifest);
    expect((await getManifest(manifestRequest())).status).toBe(502);
  });

  it("refuses a stored manifest with an escaping entry path", async () => {
    const manifest = manifestJson({ entries: { "../../etc/x": sha("x") } });
    store(manifest);
    await insertRelease(manifest);
    expect((await getManifest(manifestRequest())).status).toBe(502);
  });
});

describe("GET /api/release/artifact", () => {
  async function serve(query: string, headers?: Record<string, string>) {
    const manifest = manifestJson();
    store(manifest);
    await insertRelease(manifest);
    return getArtifact(artifactRequest(query, headers));
  }

  it("serves a listed file of an active release with its signed hash", async () => {
    const res = await serve(`release_version=2&path=agent&sha256=${sha(AGENT_BYTES)}`);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(AGENT_BYTES)).toBe(true);
    expect(res.headers.get("X-Content-SHA256")).toBe(sha(AGENT_BYTES));
  });

  it.each([
    "path=agent",
    "release_version=abc&path=agent",
    "release_version=0&path=agent",
    "release_version=2",
  ])("rejects a malformed request (%s)", async (query) => {
    expect((await serve(query)).status).toBe(400);
  });

  it.each(["../storage/manifests/release-canary_0-v2.json", "/etc/passwd", "constructor", "__proto__", "not-listed"])(
    "serves only paths the manifest lists (%s)",
    async (p) => {
      const res = await serve(`release_version=2&path=${encodeURIComponent(p)}`);
      expect(res.status).toBe(404);
    }
  );

  it.each([
    ["halted", { status: "halted" }],
    ["of another ring", { ring: "prod" }],
    ["of another number", { releaseVersion: 3 }],
  ])("is 404 for a release that is not active for the agent's ring (%s)", async (_case, overrides) => {
    const manifest = manifestJson();
    store(manifest);
    await insertRelease(manifest, overrides);
    expect((await getArtifact(artifactRequest("release_version=2&path=agent"))).status).toBe(404);
  });

  it("is 409 when the caller expected a different hash than the signed one", async () => {
    const res = await serve(`release_version=2&path=agent&sha256=${"b".repeat(64)}`);
    expect(res.status).toBe(409);
  });

  it("is 502 when the stored file no longer matches the signed manifest", async () => {
    const manifest = manifestJson();
    store(manifest, { agent: Buffer.from("swapped on disk"), watchdog: WATCHDOG_BYTES });
    await insertRelease(manifest);
    const res = await getArtifact(artifactRequest("release_version=2&path=agent"));
    expect(res.status).toBe(502);
  });

  it("sends the bytes as an octet stream with their length", async () => {
    const res = await serve("release_version=2&path=watchdog");
    expect(res.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(res.headers.get("Content-Length")).toBe(String(WATCHDOG_BYTES.length));
  });

  it("names the parameter it refuses", async () => {
    expect(await (await serve("release_version=1.5&path=agent")).json()).toEqual({
      error: "Missing or invalid 'release_version' query parameter",
    });
    expect(await (await getArtifact(artifactRequest("release_version=2"))).json()).toEqual({ error: "Missing 'path' query parameter" });
  });

  it("names both hashes on a mismatch", async () => {
    const res = await serve(`release_version=2&path=agent&sha256=${"b".repeat(64)}`);
    expect(await res.json()).toEqual({ error: "Hash mismatch", expected: "b".repeat(64), actual: sha(AGENT_BYTES) });
  });

  it("is 404 when the manifest lists a file that is missing from storage", async () => {
    const manifest = manifestJson();
    store(manifest, { watchdog: WATCHDOG_BYTES });
    await insertRelease(manifest);
    const res = await getArtifact(artifactRequest("release_version=2&path=agent"));
    expect(res.status).toBe(404);
  });
});

describe("POST /api/release (publish)", () => {
  function post(body: unknown, from = caller) {
    return new NextRequest("http://localhost/api/release", {
      method: "POST",
      headers: { "x-tenant-id": from.tenantId, "x-user-id": from.userId, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  function publishBody(manifest: Buffer, overrides: Record<string, unknown> = {}) {
    return {
      ring: "canary_0",
      releaseVersion: 2,
      manifestUrl: MANIFEST_URL,
      manifestSha256: sha(manifest),
      ...overrides,
    };
  }

  const releases = () => db.query.binaryReleases.findMany({ where: eq(binaryReleases.tenantId, caller.tenantId) });

  it("publishes a release whose manifest and artifacts are all in storage", async () => {
    const manifest = manifestJson();
    store(manifest);
    const res = await publish(post(publishBody(manifest)));
    expect(res.status).toBe(200);
    expect(await releases()).toHaveLength(1);
    expect(await db.$count(auditLogs)).toBe(1);
  });

  it("creates the row and its audit entry from the request, and answers with the row", async () => {
    const manifest = manifestJson();
    store(manifest);
    const body = publishBody(manifest, { releasedAt: "2026-10-12T09:30:00.000Z" });
    const res = await publish(post(body));
    const data = {
      tenantId: caller.tenantId,
      ring: "canary_0",
      releaseVersion: 2,
      manifestUrl: body.manifestUrl,
      manifestSha256: body.manifestSha256,
      status: "active",
      releasedAt: new Date("2026-10-12T09:30:00.000Z"),
    };
    const [created] = await releases();
    expect(created).toMatchObject(data);
    const audit = await db.query.auditLogs.findMany();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      tenantId: caller.tenantId,
      userId: caller.userId,
      action: "release.create",
      resource: `binary_releases/${created.id}`,
      details: { ring: "canary_0", releaseVersion: 2, manifestUrl: body.manifestUrl, entries: 2 },
    });
    expect(await res.json()).toEqual({
      status: "created",
      release: { ...data, id: created.id, createdAt: created.createdAt.toISOString(), releasedAt: "2026-10-12T09:30:00.000Z" },
    });
  });

  it("names the ring's latest version when it refuses a release that is not newer", async () => {
    const manifest = manifestJson();
    store(manifest);
    await insertRelease(manifestJson({ release_version: 3 }), { releaseVersion: 3, status: "rolled_back" });
    const res = await publish(post(publishBody(manifest)));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "releaseVersion must be greater than the ring's latest release",
      latest: 3,
    });
  });

  it("answers 409, not 500, when a concurrent publish took the version first", async () => {
    const manifest = manifestJson();
    store(manifest);
    // Release 2 lands between the route's read of the ring's latest and its insert.
    await insertRelease(manifest);
    race.hideNewestRelease = true;
    const res = await publish(post(publishBody(manifest)));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "A release with this version already exists for the ring" });
    expect(await db.$count(auditLogs)).toBe(0);
  });

  it("names the missing artifact when it refuses to publish", async () => {
    const manifest = manifestJson();
    store(manifest, { watchdog: WATCHDOG_BYTES });
    const res = await publish(post(publishBody(manifest)));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/^Artifact "agent": /);
  });

  it("refuses a release that is not newer than the ring's latest", async () => {
    const manifest = manifestJson();
    store(manifest);
    await insertRelease(manifest);
    const res = await publish(post(publishBody(manifest)));
    expect(res.status).toBe(409);
    expect(await releases()).toHaveLength(1);
  });

  it("refuses to publish when an artifact is missing from storage", async () => {
    const manifest = manifestJson();
    store(manifest, { watchdog: WATCHDOG_BYTES });
    const res = await publish(post(publishBody(manifest)));
    expect(res.status).toBe(422);
    expect(await releases()).toHaveLength(0);
  });

  it("refuses to publish when an artifact does not hash to its signed value", async () => {
    const manifest = manifestJson();
    store(manifest, { agent: Buffer.from("not the signed bytes"), watchdog: WATCHDOG_BYTES });
    expect((await publish(post(publishBody(manifest)))).status).toBe(422);
  });

  it("refuses when the supplied manifest hash or version does not match the file", async () => {
    const manifest = manifestJson();
    store(manifest);
    expect((await publish(post(publishBody(manifest, { manifestSha256: "c".repeat(64) })))).status).toBe(422);
    expect((await publish(post(publishBody(manifest, { releaseVersion: 3 })))).status).toBe(422);
  });

  it("rejects an invalid body", async () => {
    const res = await publish(post({ ring: "nope", releaseVersion: 0 }));
    expect(res.status).toBe(400);
  });

  it("refuses a plain member before reading the body (#837)", async () => {
    await callerRole("member");
    const manifest = manifestJson();
    store(manifest);
    expect((await publish(post(publishBody(manifest)))).status).toBe(403);
    expect(await releases()).toHaveLength(0);
    // An invalid body still gets 403, not the schema's 400: the gate runs first.
    expect((await publish(post({ ring: "nope", releaseVersion: 0 }))).status).toBe(403);
  });

  it("refuses a caller with no membership row at all (#837)", async () => {
    await db.delete(authMember).where(eq(authMember.organizationId, caller.tenantId));
    const manifest = manifestJson();
    store(manifest);
    expect((await publish(post(publishBody(manifest)))).status).toBe(403);
  });

  it("accepts an admin member, not only an owner (#837)", async () => {
    await callerRole("admin");
    const manifest = manifestJson();
    store(manifest);
    expect((await publish(post(publishBody(manifest)))).status).toBe(200);
  });

  it("looks the membership up by the caller's own tenant: an owner elsewhere is no admin here (#837)", async () => {
    const elsewhere = await createTestMember("owner");
    const manifest = manifestJson();
    store(manifest);
    expect((await publish(post(publishBody(manifest), { tenantId: caller.tenantId, userId: elsewhere.userId }))).status).toBe(403);
  });

  it("without a tenant context it gets a clean 401, not a 500 (review of #831)", async () => {
    // getTenantId/getUserId throw when there is no active organization; requireTenantAdmin
    // used to let that fall through to the route's generic catch as a 500.
    const res = await publish(
      new NextRequest("http://localhost/api/release", {
        method: "POST",
        body: JSON.stringify(publishBody(manifestJson())),
      })
    );
    expect(res.status).toBe(401);
  });
});

describe("GET /api/release (list)", () => {
  it("lists only the caller's tenant, of the ring asked for", async () => {
    const manifest = manifestJson();
    const mine = await insertRelease(manifest, { ring: "prod" });
    await insertRelease(manifest, { ring: "canary_0" });
    const otherTenant = await createTestMember();
    await insertRelease(manifest, { ring: "prod", tenantId: otherTenant.tenantId });

    const res = await listReleases(
      new NextRequest("http://localhost/api/release?ring=prod", { headers: { "x-tenant-id": caller.tenantId, "x-user-id": caller.userId } })
    );
    expect(res.status).toBe(200);
    expect((await res.json()).releases.map((r: { id: string }) => r.id)).toEqual([mine.id]);
  });

  it("refuses an unknown ring or status with 400 (SV-024)", async () => {
    const headers = { "x-tenant-id": caller.tenantId, "x-user-id": caller.userId };
    const badRing = await listReleases(new NextRequest("http://localhost/api/release?ring=canary_9", { headers }));
    const badStatus = await listReleases(new NextRequest("http://localhost/api/release?status=bogus", { headers }));

    expect(badRing.status).toBe(400);
    expect((await badRing.json()).error).toBe("Invalid query parameters");
    expect(badStatus.status).toBe(400);
  });
});
