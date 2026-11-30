import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { createHash } from "crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { auditLogs, authMember, contentReleases } from "@/lib/db/schema";
import { cleanDatabase, createTestMember } from "../helpers/db";
import { POST as stageRoute } from "@/app/api/content/ioc-feed/route";
import { POST as publish } from "@/app/api/content/release/route";
import { MAX_STAGE_BODY_BYTES } from "@/lib/ioc/stage";

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const HASH = "275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f";
const PLAIN = `# lab\nsha256:${HASH}\nip:203.0.113.9\ndomain:Evil.Example.Org.\n`;
const CSV = `indicator,type\n${HASH},sha256\n203.0.113.9,ip\nevil.example.org,domain\n`;
const FEED_TEXT = `domain:evil.example.org\nip:203.0.113.9\nsha256:${HASH}\n`;

describe("POST /api/content/ioc-feed, then POST /api/content/release", () => {
  let originalCwd: string;
  let sandbox: string;
  let caller: { tenantId: string; userId: string };
  const req = (url: string, body: unknown) =>
    new NextRequest(`http://localhost${url}`, {
      method: "POST",
      headers: { "x-tenant-id": caller.tenantId, "x-user-id": caller.userId, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const stageReq = (body: unknown) => req("/api/content/ioc-feed", body);
  const artifacts = () => join(sandbox, "storage", "artifacts");

  beforeEach(async () => {
    await cleanDatabase();
    originalCwd = process.cwd();
    sandbox = join(originalCwd, ".test-sandbox-ioc-stage");
    mkdirSync(join(sandbox, "storage", "manifests"), { recursive: true });
    process.chdir(sandbox);
    caller = await createTestMember("owner");
    // provisionTenant's own `tenant.create` row is not what these tests count.
    await db.delete(auditLogs);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(sandbox, { recursive: true, force: true });
  });

  it("stages the feed and its version file under their hashes and answers the entries", async () => {
    const res = await stageRoute(stageReq({ feed: "lab", version: "v1", source: { format: "plain", text: PLAIN } }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("staged");
    expect(body.entries.map((e: { path: string }) => e.path)).toEqual(["ioc/lab.txt", "ioc/VERSION"]);
    for (const e of body.entries) {
      expect(sha(readFileSync(join(artifacts(), e.sha256)))).toBe(e.sha256);
    }
    expect(readFileSync(join(artifacts(), body.entries[0].sha256), "utf8")).toBe(FEED_TEXT);
    expect(readdirSync(artifacts()).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    const audit = await db.select().from(auditLogs);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ tenantId: caller.tenantId, userId: caller.userId, action: "content.ioc_feed.stage" });
  });

  it("is idempotent: staging the same source twice is the same file", async () => {
    const a = await (await stageRoute(stageReq({ feed: "lab", source: { format: "plain", text: PLAIN } }))).json();
    const b = await (await stageRoute(stageReq({ feed: "lab", source: { format: "plain", text: PLAIN } }))).json();
    expect(b.entries).toEqual(a.entries);
    expect(readdirSync(artifacts())).toEqual([a.entries[0].sha256]);
  });

  it("stages the same content from concurrent requests without one failing the other, and leaves no temporary file", async () => {
    const results = await Promise.all(Array.from({ length: 25 }, () => stageRoute(stageReq({ feed: "lab", source: { format: "plain", text: PLAIN } }))));
    expect(results.map((r) => r.status)).toEqual(Array(25).fill(200));
    const names = readdirSync(artifacts());
    expect(names.filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(names).toHaveLength(1);
  });

  it("goes from a CSV source to an accepted release: the staged entries are what publish checks", async () => {
    const staged = await (
      await stageRoute(
        stageReq({
          feed: "lab",
          version: "2026-10-28",
          source: { format: "csv", csv: CSV, valueColumn: "indicator", typeColumn: "type" },
        })
      )
    ).json();

    // What the operator does next: put the entries in the unsigned manifest and sign it offline.
    const manifest = Buffer.from(
      JSON.stringify({
        schema_version: 1,
        release_version: 1,
        ring: "canary_0",
        released_at: "2026-10-28T09:30:00Z",
        entries: staged.entries,
        signature: "00",
      })
    );
    writeFileSync(join(sandbox, "storage", "manifests", "content-canary_0-v1.json"), manifest);

    const res = await publish(
      req("/api/content/release", {
        ring: "canary_0",
        manifestUrl: "storage://manifests/content-canary_0-v1.json",
        manifestSha256: sha(manifest),
      })
    );
    expect(res.status).toBe(200);
    expect(
      await db.$count(contentReleases, and(eq(contentReleases.tenantId, caller.tenantId), eq(contentReleases.releaseVersion, 1)))
    ).toBe(1);
  });

  it("refuses a source with no indicator (422) and writes nothing", async () => {
    const res = await stageRoute(stageReq({ feed: "lab", source: { format: "plain", text: "garbage\n" } }));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toContain("No indicator survived");
    expect(existsSync(artifacts())).toBe(false);
    expect(await db.$count(auditLogs)).toBe(0);
  });

  it("refuses a body over the cap (413) before parsing it, and one that is not JSON (400)", async () => {
    const big = JSON.stringify({ feed: "lab", source: { format: "plain", text: "x".repeat(MAX_STAGE_BODY_BYTES) } });
    const raw = (body: string) =>
      new NextRequest("http://localhost/api/content/ioc-feed", {
        method: "POST",
        headers: { "x-tenant-id": caller.tenantId, "x-user-id": caller.userId, "content-type": "application/json" },
        body,
      });
    const res = await stageRoute(raw(big));
    expect(res.status).toBe(413);
    const garbage = await stageRoute(raw("{nope"));
    expect(garbage.status).toBe(400);
    expect(existsSync(artifacts())).toBe(false);
  });

  it("accepts a feed over nginx's old 1 MiB default", async () => {
    const lines = Array.from({ length: 20_000 }, (_, i) => `ip:203.${(i >> 8) & 255}.${i & 255}.9`).join("\n");
    expect(lines.length).toBeGreaterThan(1024 * 1024 * 0.25);
    const text = `${lines}\n${"# padding ".repeat(110_000)}\n`;
    expect(text.length).toBeGreaterThan(1024 * 1024);
    const res = await stageRoute(stageReq({ feed: "lab", source: { format: "plain", text } }));
    expect(res.status).toBe(200);
  });

  it("refuses a malformed request (400) and a plain member (403) before reading anything", async () => {
    expect((await stageRoute(stageReq({ feed: "lab" }))).status).toBe(400);
    expect((await stageRoute(stageReq({ feed: "lab", source: { format: "xml", text: "" } }))).status).toBe(400);
    await db
      .update(authMember)
      .set({ role: "member" })
      .where(and(eq(authMember.organizationId, caller.tenantId), eq(authMember.userId, caller.userId)));
    const res = await stageRoute(stageReq({ feed: "lab", source: { format: "plain", text: PLAIN } }));
    expect(res.status).toBe(403);
    expect(existsSync(artifacts())).toBe(false);
  });
});

afterAll(async () => {
  await cleanDatabase();
});
