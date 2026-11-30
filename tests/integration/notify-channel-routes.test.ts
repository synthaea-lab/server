import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { and, asc, eq, like } from "drizzle-orm";
import { db } from "@/lib/db";
import { auditLogs, hunts, notificationChannels, notifications } from "@/lib/db/schema";
import { cleanDatabase, createTestMember } from "../helpers/db";
import { makeChannel, NOTIFY_KEY } from "../helpers/notify";

// Channel creation resolves the target URL; a fixed public address keeps these tests off DNS.
vi.mock("@/lib/notify/guard", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/notify/guard")>();
  return {
    ...real,
    resolvePublicTarget: (url: string, options?: object) =>
      real.resolvePublicTarget(url, { ...options, resolve: async () => ["93.184.216.34"] }),
  };
});

import { GET, POST } from "@/app/api/notify/channels/route";
import { PATCH, DELETE } from "@/app/api/notify/channels/[id]/route";
import { POST as testSend } from "@/app/api/notify/channels/[id]/test/route";
import { openSecret, openUrl } from "@/lib/notify/secret";

type Caller = { tenantId: string; userId: string };

const request = (method: string, caller: Caller, body?: unknown) =>
  new NextRequest("http://localhost/api/notify/channels", {
    method,
    headers: { "x-tenant-id": caller.tenantId, "x-user-id": caller.userId, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = (id: string) => ({ params: { id } });

/** The tenant's audit rows of the notification channels, oldest first. */
const channelAudits = (tenantId: string) =>
  db.query.auditLogs.findMany({
    where: and(eq(auditLogs.tenantId, tenantId), like(auditLogs.action, "notify.channel.%")),
    orderBy: asc(auditLogs.timestamp),
  });

async function mkHunt(tenantId: string) {
  const [hunt] = await db.insert(hunts).values({ tenantId, ownerId: "u", name: "h", query: { version: 1, lastHours: 24 } }).returning();
  return hunt;
}

/** A notification row of `channel`, `failed` or still waiting. */
async function notification(channel: { id: string; tenantId: string }, subject: string, seq: number, failed: boolean) {
  const [row] = await db
    .insert(notifications)
    .values({
      tenantId: channel.tenantId,
      channelId: channel.id,
      event: "host.degraded",
      subject,
      seq,
      payload: {},
      ...(failed ? { failedAt: new Date(), attempts: 7, lastError: "http_status" } : {}),
    })
    .returning();
  return row;
}

async function storedChannel(id: string) {
  const channel = await db.query.notificationChannels.findFirst({ where: eq(notificationChannels.id, id) });
  if (!channel) throw new Error(`notification channel ${id} is not stored`);
  return channel;
}

async function storedNotification(id: string) {
  const row = await db.query.notifications.findFirst({ where: eq(notifications.id, id) });
  if (!row) throw new Error(`notification ${id} is not stored`);
  return row;
}

describe("notification channel routes (real database)", () => {
  let admin: Caller;
  beforeEach(async () => {
    await cleanDatabase();
    process.env.NOTIFY_SECRET_KEY = NOTIFY_KEY;
    admin = await createTestMember("owner");
  });
  afterAll(async () => {
    await cleanDatabase();
  });

  it("every write refuses a plain member", async () => {
    const member = await createTestMember("member");
    const channel = await makeChannel(db, member.tenantId);
    expect((await POST(request("POST", member, { url: "https://hooks.example.com/" }))).status).toBe(403);
    expect((await PATCH(request("PATCH", member, { action: "disable" }), ctx(channel.id))).status).toBe(403);
    expect((await DELETE(request("DELETE", member), ctx(channel.id))).status).toBe(403);
    expect((await testSend(request("POST", member), ctx(channel.id))).status).toBe(403);
    expect(await db.query.notificationChannels.findMany({ where: eq(notificationChannels.tenantId, member.tenantId) })).toEqual([channel]);
  });

  it("a member can list, and sees the host only: no path, no secret", async () => {
    const member = await createTestMember("member");
    const channel = await makeChannel(db, member.tenantId, { url: "https://hooks.example.com/secret-path" });
    for (let seq = 1; seq <= 3; seq++) await notification(channel, `a${seq}`, 1, false);
    await notification(channel, "gone", 1, true);
    const res = await GET(request("GET", member));
    const text = JSON.stringify(await res.json());
    expect(res.status).toBe(200);
    expect(text).toContain("hooks.example.com");
    expect(text).not.toContain("secret-path");
    expect(text).not.toContain("urlSealed");
    expect(text).not.toContain("secretSealed");
    expect(text).not.toContain("prevSecret");
    expect(text).toContain('"backlog":3');
  });

  it("creates a channel, returns the secret once, audits without it", async () => {
    // A path long and distinctive enough that it cannot appear in random ciphertext by chance:
    // the stored `urlSealed` and `secretSealed` are base64 of random bytes, so a two-character
    // substring such as "/x" turned up in them about once in a few hundred runs (#938).
    const path = "/services/T0SENTINEL/B0PATHSEGMENT/xoxb-leak-canary-7f3a91c2d4";
    const url = `https://hooks.example.com${path}`;
    const res = await POST(request("POST", admin, { url }));
    const body = await res.json();
    expect(res.status).toBe(201);
    expect(body.secret).toMatch(/^whsec_[0-9a-f]{48}$/);
    expect(JSON.stringify(body.channel)).not.toContain(body.secret);
    expect(JSON.stringify(body.channel)).not.toContain(path);
    const stored = await storedChannel(body.channel.id);
    expect(JSON.stringify(stored)).not.toContain(body.secret);
    // The URL's path is a credential for many receivers: only the host is stored in clear. Checked
    // on the whole stored record (the sentinel is too long to be a coincidence of base64) and on
    // every field that is not sealed, where any occurrence would be a real leak.
    expect(JSON.stringify(stored)).not.toContain(path);
    const { urlSealed, secretSealed, ...clear } = stored;
    expect(JSON.stringify(clear)).not.toContain(path);
    expect(JSON.stringify(clear)).not.toContain("T0SENTINEL");
    expect(stored).toMatchObject({ host: "hooks.example.com", urlKeyId: "k1", secretKeyId: "k1", createdBy: admin.userId });
    // What the sealed columns hold is what they should: the URL, and the secret that was returned
    // once, each recoverable only with the key and the channel's own associated data.
    expect(openUrl({ keyId: stored.urlKeyId, sealed: urlSealed }, stored.id)).toBe(url);
    expect(openSecret({ keyId: stored.secretKeyId, sealed: secretSealed }, stored.id)).toBe(body.secret);
    expect(openUrl({ keyId: stored.urlKeyId, sealed: urlSealed }, "another-channel")).toBeNull();
    const audits = await channelAudits(admin.tenantId);
    expect(audits.map((a) => a.action)).toEqual(["notify.channel.create"]);
    expect(JSON.stringify(audits)).not.toContain(body.secret);
    expect(JSON.stringify(audits)).not.toContain(path);
  });

  it("is disabled when no key is configured, and refuses private or non-443 URLs", async () => {
    delete process.env.NOTIFY_SECRET_KEY;
    expect((await POST(request("POST", admin, { url: "https://hooks.example.com/" }))).status).toBe(503);
    process.env.NOTIFY_SECRET_KEY = NOTIFY_KEY;
    expect((await POST(request("POST", admin, { url: "http://hooks.example.com/" }))).status).toBe(400);
    expect((await POST(request("POST", admin, { url: "https://hooks.example.com:8443/" }))).status).toBe(400);
    expect((await POST(request("POST", admin, { url: "https://127.0.0.1/" }))).status).toBe(400);
    expect(await db.$count(notificationChannels)).toBe(0);
  });

  it("the channel cap holds for admins adding channels at the same time", async () => {
    for (let i = 0; i < 4; i++) await makeChannel(db, admin.tenantId);
    const statuses = await Promise.all(
      Array.from({ length: 3 }, async () => (await POST(request("POST", admin, { url: "https://hooks.example.com/" }))).status)
    );
    expect(statuses.sort()).toEqual([201, 409, 409]);
    expect(await db.$count(notificationChannels, eq(notificationChannels.tenantId, admin.tenantId))).toBe(5);
    expect((await channelAudits(admin.tenantId)).map((a) => a.action)).toEqual(["notify.channel.create"]);
  });

  it("re-enabling a channel restarts the count of consecutive failures", async () => {
    const channel = await makeChannel(db, admin.tenantId, { status: "paused" });
    expect((await PATCH(request("PATCH", admin, { action: "enable" }), ctx(channel.id))).status).toBe(200);
    const stored = await storedChannel(channel.id);
    expect(stored.status).toBe("active");
    expect(stored.pauseCountFrom).toBeInstanceOf(Date);
  });

  it("caps channels per tenant and refuses another tenant's hunt", async () => {
    for (let i = 0; i < 5; i++) await makeChannel(db, admin.tenantId);
    expect((await POST(request("POST", admin, { url: "https://hooks.example.com/" }))).status).toBe(409);
    await db.delete(notificationChannels).where(eq(notificationChannels.tenantId, admin.tenantId));
    const other = await createTestMember("owner");
    const theirs = await mkHunt(other.tenantId);
    expect((await POST(request("POST", admin, { url: "https://hooks.example.com/", huntIds: [theirs.id] }))).status).toBe(400);
    const mine = await mkHunt(admin.tenantId);
    // A repeated id is one hunt.
    const created = await POST(request("POST", admin, { url: "https://hooks.example.com/", huntIds: [mine.id, mine.id] }));
    expect(created.status).toBe(201);
  });

  it("rotate returns a new secret once; disable and enable are audited", async () => {
    const channel = await makeChannel(db, admin.tenantId);
    const res = await PATCH(request("PATCH", admin, { action: "rotate_secret" }), ctx(channel.id));
    const rotation = await res.json();
    expect(rotation.secret).toMatch(/^whsec_/);
    // The previous secret keeps signing for 24 hours.
    const stored = await storedChannel(channel.id);
    expect(stored.prevSecretSealed).toBe(channel.secretSealed);
    expect(stored.prevSecretKeyId).toBe("k1");
    expect(openSecret({ keyId: stored.secretKeyId, sealed: stored.secretSealed }, channel.id)).toBe(rotation.secret);
    const hours = ((stored.prevSecretUntil?.getTime() ?? 0) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    expect(JSON.stringify(rotation)).not.toContain("prevSecretSealed");
    await PATCH(request("PATCH", admin, { action: "disable" }), ctx(channel.id));
    await PATCH(request("PATCH", admin, { action: "enable" }), ctx(channel.id));
    const audits = await channelAudits(admin.tenantId);
    expect(JSON.stringify(audits)).not.toContain(rotation.secret);
    expect(audits.map((a) => a.action)).toEqual(["notify.channel.rotate_secret", "notify.channel.disable", "notify.channel.enable"]);
  });

  it("resend_failed requeues the failed rows no later row supersedes, and is audited with the count", async () => {
    const channel = await makeChannel(db, admin.tenantId);
    const kept = [await notification(channel, "a", 1, true), await notification(channel, "b", 1, true)];
    const superseded = await notification(channel, "c", 1, true);
    await notification(channel, "c", 2, false);
    const res = await PATCH(request("PATCH", admin, { action: "resend_failed" }), ctx(channel.id));
    expect(res.status).toBe(200);
    expect((await res.json()).resent).toBe(2);
    for (const row of kept) {
      expect(await storedNotification(row.id)).toMatchObject({ failedAt: null, attempts: 0, lastError: null });
    }
    expect((await storedNotification(superseded.id)).failedAt).toBeInstanceOf(Date);
    const [audit] = await channelAudits(admin.tenantId);
    expect(audit).toMatchObject({ action: "notify.channel.resend_failed", details: { resent: 2 } });
  });

  it("a test send is limited to a few a minute per tenant", async () => {
    const channel = await makeChannel(db, admin.tenantId);
    const other = await createTestMember("owner");
    const sent = { userId: admin.userId, action: "notify.channel.test", resource: `notification_channels/${channel.id}` };
    await db.insert(auditLogs).values(Array.from({ length: 5 }, () => ({ ...sent, tenantId: admin.tenantId })));
    await db.insert(auditLogs).values(Array.from({ length: 5 }, () => ({ ...sent, tenantId: other.tenantId })));
    expect((await testSend(request("POST", admin), ctx(channel.id))).status).toBe(429);
    // Sends older than a minute, and another tenant's, do not count.
    await db.update(auditLogs).set({ timestamp: new Date(Date.now() - 120_000) }).where(eq(auditLogs.tenantId, admin.tenantId));
    const blocked = await makeChannel(db, admin.tenantId, { urlKeyId: "gone" });
    expect(await (await testSend(request("POST", admin), ctx(blocked.id))).json()).toEqual({ ok: false, errorClass: "blocked" });
  });

  it("update changes only the fields it is given and refuses another tenant's hunt", async () => {
    const channel = await makeChannel(db, admin.tenantId, { events: ["host.degraded"] });
    const other = await createTestMember("owner");
    const theirs = await mkHunt(other.tenantId);
    const refused = await PATCH(request("PATCH", admin, { action: "update", huntIds: [theirs.id] }), ctx(channel.id));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "Unknown hunt" });
    expect(await storedChannel(channel.id)).toEqual(channel);

    const mine = await mkHunt(admin.tenantId);
    const res = await PATCH(request("PATCH", admin, { action: "update", huntIds: [mine.id], cooldownSeconds: 3600 }), ctx(channel.id));
    expect(res.status).toBe(200);
    expect(Object.keys(await res.json())).toEqual(["channel"]);
    expect(await storedChannel(channel.id)).toEqual({
      ...channel,
      huntIds: [mine.id],
      cooldownSeconds: 3600,
    });
    const [audit] = await channelAudits(admin.tenantId);
    expect(audit).toMatchObject({
      tenantId: admin.tenantId,
      userId: admin.userId,
      action: "notify.channel.update",
      resource: `notification_channels/${channel.id}`,
      details: { events: ["host.degraded"], huntIds: [mine.id], status: "active" },
    });
  });

  it("rotate answers when the previous secret stops signing, and is refused without a key", async () => {
    const channel = await makeChannel(db, admin.tenantId);
    const body = await (await PATCH(request("PATCH", admin, { action: "rotate_secret" }), ctx(channel.id))).json();
    expect(Object.keys(body)).toEqual(["channel", "secret", "previousSecretValidUntil"]);
    expect(new Date(body.previousSecretValidUntil).getTime()).toBeGreaterThan(Date.now());
    delete process.env.NOTIFY_SECRET_KEY;
    const refused = await PATCH(request("PATCH", admin, { action: "rotate_secret" }), ctx(channel.id));
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: "Notifications are not configured on this server" });
  });

  it("refuses an unknown action or field with 400", async () => {
    const channel = await makeChannel(db, admin.tenantId);
    expect((await PATCH(request("PATCH", admin, { action: "explode" }), ctx(channel.id))).status).toBe(400);
    expect((await PATCH(request("PATCH", admin, { action: "update", url: "https://x.example/" }), ctx(channel.id))).status).toBe(400);
  });

  it("looks a channel up inside the caller's tenant only", async () => {
    const other = await createTestMember("owner");
    const theirs = await makeChannel(db, other.tenantId);
    expect((await PATCH(request("PATCH", admin, { action: "disable" }), ctx(theirs.id))).status).toBe(404);
    expect((await DELETE(request("DELETE", admin), ctx(theirs.id))).status).toBe(404);
    expect((await testSend(request("POST", admin), ctx(theirs.id))).status).toBe(404);
    expect(await storedChannel(theirs.id)).toEqual(theirs);
  });

  it("deletes a channel with its rows, and audits it", async () => {
    const channel = await makeChannel(db, admin.tenantId);
    await notification(channel, "a", 1, false);
    expect(await (await DELETE(request("DELETE", admin), ctx(channel.id))).json()).toEqual({ status: "deleted" });
    expect(await db.$count(notificationChannels)).toBe(0);
    expect(await db.$count(notifications)).toBe(0);
    expect(await channelAudits(admin.tenantId)).toMatchObject([{ action: "notify.channel.delete", details: { host: "hooks.example.com" } }]);
  });
});
