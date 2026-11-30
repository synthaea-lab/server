import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { cleanDatabase, createTestTenant } from "../helpers/db";
import { db } from "@/lib/db";
import {
  agents,
  auditLogs,
  authMember,
  authUser,
  binaryReleases,
  contentReleases,
  corpusVersions,
  notificationChannels,
} from "@/lib/db/schema";

// Fault injection: while `failAudit` is set, writing an audit row throws, as a failed insert
// would. The mutation it audits must then not be committed either.
const fault = vi.hoisted(() => ({ failAudit: false }));
vi.mock("@/lib/audit", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...real,
    recordAudit: (...args: Parameters<typeof real.recordAudit>) => {
      if (fault.failAudit) throw new Error("injected audit failure");
      return real.recordAudit(...args);
    },
  };
});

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

// The publish routes check the manifest and artifacts in storage first; that is not what these
// tests are about, so both checks pass.
vi.mock("@/lib/content/publish", () => ({
  validatePublishable: async () => ({ ok: true, manifest: { entries: [{}] } }),
}));
vi.mock("@/lib/content/release-manifest", () => ({
  loadReleaseManifest: async () => ({ ok: true, manifest: { entries: { agent: "0".repeat(64) } } }),
  loadReleaseArtifact: async () => ({ ok: true }),
}));

// Channel creation resolves the target URL; a fixed public address keeps these tests off DNS.
vi.mock("@/lib/notify/guard", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/notify/guard")>();
  return {
    ...real,
    resolvePublicTarget: (url: string, options?: object) =>
      real.resolvePublicTarget(url, { ...options, resolve: async () => ["93.184.216.34"] }),
  };
});

import { POST as halt } from "@/app/api/content/halt/route";
import { POST as rollback } from "@/app/api/content/rollback/route";
import { POST as publishContent } from "@/app/api/content/release/route";
import { POST as publishBinary } from "@/app/api/release/route";
import { POST as finalizeCorpus } from "@/app/api/corpus/finalize/route";
import { POST as assignRing } from "@/app/api/agents/[agentId]/ring/route";
import { POST as enroll } from "@/app/api/enrollment/route";
import { POST as createChannel } from "@/app/api/notify/channels/route";
import { PATCH as changeChannel, DELETE as deleteChannel } from "@/app/api/notify/channels/[id]/route";
import { makeChannel, NOTIFY_KEY } from "../helpers/notify";

async function admin() {
  const [user] = await db
    .insert(authUser)
    .values({ id: randomUUID(), email: `${randomUUID()}@example.com`, name: "U" })
    .returning();
  const tenant = await createTestTenant(undefined, { userId: user.id });
  await db
    .update(authMember)
    .set({ role: "admin" })
    .where(and(eq(authMember.organizationId, tenant.id), eq(authMember.userId, user.id)));
  // provisionTenant's own `tenant.create` row is not what these tests count.
  await db.delete(auditLogs);
  return { tenantId: tenant.id, userId: user.id };
}

const release = (tenantId: string, ring: string, releaseVersion: number, status: string) =>
  db.insert(contentReleases).values({
    tenantId,
    ring,
    releaseVersion,
    manifestUrl: `m/${ring}/${releaseVersion}`,
    manifestSha256: "0".repeat(64),
    status,
    releasedAt: new Date(),
  });

/** The row a read found, or a failure naming what was missing. */
async function found<Row>(read: Promise<Row | undefined>, what: string): Promise<Row> {
  const row = await read;
  if (!row) throw new Error(`no ${what}`);
  return row;
}

const send = (method: string, url: string, a: { tenantId: string; userId: string }, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "x-tenant-id": a.tenantId, "x-user-id": a.userId, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const post = (url: string, a: { tenantId: string; userId: string }, body: unknown) => send("POST", url, a, body);

/** Runs `call` with every audit insert failing, and the route's error log silenced. */
async function withFailingAudit(call: () => Promise<Response>): Promise<Response> {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  fault.failAudit = true;
  try {
    return await call();
  } finally {
    fault.failAudit = false;
    errors.mockRestore();
  }
}

const statuses = async (tenantId: string) =>
  Object.fromEntries(
    (await db.query.contentReleases.findMany({ where: eq(contentReleases.tenantId, tenantId), orderBy: asc(contentReleases.releaseVersion) })).map(
      (r) => [r.releaseVersion, r.status]
    )
  );

const MANIFEST = { manifestUrl: "https://example.com/m.json", manifestSha256: "a".repeat(64) };

describe("audited control-plane mutations commit with their audit row or not at all", () => {
  beforeEach(async () => {
    fault.failAudit = false;
    await cleanDatabase();
  });
  afterAll(async () => {
    await cleanDatabase();
  });

  it("a rollback whose audit insert fails changes neither release: the ring keeps its active one", async () => {
    const a = await admin();
    await release(a.tenantId, "prod", 1, "rolled_back");
    await release(a.tenantId, "prod", 2, "active");
    fault.failAudit = true;
    const res = await rollback(post("/api/content/rollback", a, { ring: "prod" }));
    expect(res.status).toBe(500);
    expect(await statuses(a.tenantId)).toEqual({ 1: "rolled_back", 2: "active" });
    expect(await db.$count(auditLogs)).toBe(0);
  });

  it("two concurrent rollbacks of a ring run one after the other, each on the state the other left", async () => {
    const a = await admin();
    await release(a.tenantId, "prod", 1, "rolled_back");
    await release(a.tenantId, "prod", 2, "rolled_back");
    await release(a.tenantId, "prod", 3, "active");
    const [r1, r2] = await Promise.all([
      rollback(post("/api/content/rollback", a, { ring: "prod" })),
      rollback(post("/api/content/rollback", a, { ring: "prod" })),
    ]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    // 3 -> 2, then 2 -> 1: never both from 3 to 2.
    const audits = await db.query.auditLogs.findMany({ where: eq(auditLogs.action, "content.release.rollback") });
    const moves = audits
      .map((x) => x.details as { fromVersion: number; toVersion: number })
      .map((d) => `${d.fromVersion}->${d.toVersion}`)
      .sort();
    expect(moves).toEqual(["2->1", "3->2"]);
    expect(await statuses(a.tenantId)).toEqual({ 1: "active", 2: "rolled_back", 3: "rolled_back" });
  });

  it("a halt whose audit insert fails leaves the release active", async () => {
    const a = await admin();
    await release(a.tenantId, "prod", 1, "active");
    fault.failAudit = true;
    const res = await halt(post("/api/content/halt", a, { ring: "prod" }));
    expect(res.status).toBe(500);
    expect(await statuses(a.tenantId)).toEqual({ 1: "active" });
    expect(await db.$count(auditLogs)).toBe(0);
  });

  it("a content release whose audit insert fails is not published", async () => {
    const a = await admin();
    fault.failAudit = true;
    const res = await publishContent(post("/api/content/release", a, { ring: "prod", ...MANIFEST }));
    expect(res.status).toBe(500);
    expect(await db.$count(contentReleases)).toBe(0);

    fault.failAudit = false;
    const ok = await publishContent(post("/api/content/release", a, { ring: "prod", ...MANIFEST }));
    expect(ok.status).toBe(200);
    expect(await statuses(a.tenantId)).toEqual({ 1: "active" });
    expect(await db.$count(auditLogs, eq(auditLogs.action, "content.release.create"))).toBe(1);
  });

  it("a content release that loses the number race is still a 409", async () => {
    const a = await admin();
    // A release numbered 1 lands between the route's read of the highest release and its
    // insert; the route then tries number 1 too.
    await release(a.tenantId, "prod", 1, "active");
    race.hideNewestRelease = true;
    const res = await publishContent(post("/api/content/release", a, { ring: "prod", ...MANIFEST }));
    expect(res.status).toBe(409);
    expect(await db.$count(auditLogs)).toBe(0);
  });

  it("a binary release whose audit insert fails is not published", async () => {
    const a = await admin();
    fault.failAudit = true;
    const body = { ring: "prod", releaseVersion: 1, ...MANIFEST };
    const res = await publishBinary(post("/api/release", a, body));
    expect(res.status).toBe(500);
    expect(await db.$count(binaryReleases)).toBe(0);

    fault.failAudit = false;
    expect((await publishBinary(post("/api/release", a, body))).status).toBe(200);
    expect(await db.$count(binaryReleases)).toBe(1);
    expect(await db.$count(auditLogs, eq(auditLogs.action, "release.create"))).toBe(1);
  });

  it("an enrollment whose audit insert fails enrolls no agent, and a retry enrolls it", async () => {
    const a = await admin();
    const body = { enrollmentId: "lab-audit-1", hostname: "h1", version: "0.1.0" };
    const res = await withFailingAudit(() => enroll(post("/api/enrollment", a, body)));
    expect(res.status).toBe(500);
    expect(await db.$count(agents, eq(agents.enrollmentId, "lab-audit-1"))).toBe(0);
    expect(await db.$count(auditLogs)).toBe(0);
    expect(await (await enroll(post("/api/enrollment", a, body))).json()).toMatchObject({ status: "enrolled" });
    expect(await db.$count(auditLogs, eq(auditLogs.action, "enrollment.create"))).toBe(1);
  });

  it("a ring assignment whose audit insert fails leaves the agent in its ring", async () => {
    const a = await admin();
    const [agent] = await db
      .insert(agents)
      .values({ tenantId: a.tenantId, enrollmentId: randomUUID(), hostname: "h1", ring: "canary_0", lastSeen: new Date() })
      .returning();
    const res = await withFailingAudit(() =>
      assignRing(post(`/api/agents/${agent.id}/ring`, a, { ring: "prod" }), { params: { agentId: agent.id } })
    );
    expect(res.status).toBe(500);
    expect((await found(db.query.agents.findFirst({ where: eq(agents.id, agent.id) }), "agent")).ring).toBe("canary_0");
    expect(await db.$count(auditLogs)).toBe(0);
  });

  describe("notification channels", () => {
    beforeEach(() => {
      process.env.NOTIFY_SECRET_KEY = NOTIFY_KEY;
    });
    afterAll(() => {
      delete process.env.NOTIFY_SECRET_KEY;
    });

    it("a channel whose creation audit fails is not created", async () => {
      const a = await admin();
      const body = { url: "https://hooks.example.com/x", events: ["host.silent"] };
      const res = await withFailingAudit(() => createChannel(post("/api/notify/channels", a, body)));
      expect(res.status).toBe(500);
      expect(await db.$count(notificationChannels)).toBe(0);
      expect(await db.$count(auditLogs)).toBe(0);
    });

    it("a channel change whose audit fails leaves the channel as it was", async () => {
      const a = await admin();
      const channel = await makeChannel(db, a.tenantId);
      const res = await withFailingAudit(() =>
        changeChannel(send("PATCH", `/api/notify/channels/${channel.id}`, a, { action: "disable" }), {
          params: { id: channel.id },
        })
      );
      expect(res.status).toBe(500);
      const kept = await found(db.query.notificationChannels.findFirst({ where: eq(notificationChannels.id, channel.id) }), "channel");
      expect(kept.status).toBe(channel.status);
      expect(await db.$count(auditLogs)).toBe(0);
    });

    it("a channel deletion whose audit fails keeps the channel", async () => {
      const a = await admin();
      const channel = await makeChannel(db, a.tenantId);
      const res = await withFailingAudit(() =>
        deleteChannel(send("DELETE", `/api/notify/channels/${channel.id}`, a), { params: { id: channel.id } })
      );
      expect(res.status).toBe(500);
      expect(await db.$count(notificationChannels, eq(notificationChannels.id, channel.id))).toBe(1);
      expect(await db.$count(auditLogs)).toBe(0);
    });
  });

  it("a corpus finalize whose audit insert fails leaves the version collecting, and a retry finalizes it", async () => {
    const a = await admin();
    const [version] = await db
      .insert(corpusVersions)
      .values({ tenantId: a.tenantId, version: 1, status: "collecting", sampleCount: 0, collectionStart: new Date() })
      .returning();
    const storedVersion = () => found(db.query.corpusVersions.findFirst({ where: eq(corpusVersions.id, version.id) }), "corpus version");
    // The export is written under `process.cwd()/storage`.
    const originalCwd = process.cwd();
    const workDir = await mkdtemp(path.join(tmpdir(), "audited-finalize-"));
    process.chdir(workDir);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      fault.failAudit = true;
      expect((await finalizeCorpus(post("/api/corpus/finalize", a, { version: 1 }))).status).toBe(500);
      expect(await storedVersion()).toMatchObject({
        status: "collecting",
        exportUrl: null,
        finalizingSince: null,
      });
      expect(await db.$count(auditLogs)).toBe(0);

      fault.failAudit = false;
      expect((await finalizeCorpus(post("/api/corpus/finalize", a, { version: 1 }))).status).toBe(200);
      expect((await storedVersion()).status).toBe("finalized");
      expect(await db.$count(auditLogs, eq(auditLogs.action, "corpus.version.finalize"))).toBe(1);
    } finally {
      errors.mockRestore();
      process.chdir(originalCwd);
      await rm(workDir, { recursive: true, force: true });
    }
  });
});
