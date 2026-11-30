import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { cleanDatabase, createTestTenant, prisma } from "../helpers/db";
import { createTenantHeaders } from "../helpers/http";

/**
 * A finalize whose claim another finalize takes over while it exports (the export outlived
 * FINALIZE_STALE_AFTER_MS). The takeover is staged where the export first waits: when it creates
 * the export directory.
 */
const exportStarted = vi.hoisted(() => ({ hook: null as null | (() => Promise<void>) }));
vi.mock("fs/promises", async (actual) => {
  const real = await actual<typeof import("fs/promises")>();
  const mkdir = async (target: string, options: { recursive: true }) => {
    await exportStarted.hook?.();
    return real.mkdir(target, options);
  };
  return { ...real, mkdir, default: { ...real, mkdir } };
});

import { POST as finalize } from "@/app/api/corpus/finalize/route";

async function tenantWithAdmin() {
  const user = await prisma.user.create({ data: { id: randomUUID(), email: `${randomUUID()}@example.com`, name: "U" } });
  const tenant = await createTestTenant(undefined, { userId: user.id });
  await prisma.member.updateMany({ where: { organizationId: tenant.id, userId: user.id }, data: { role: "admin" } });
  return { tenantId: tenant.id, userId: user.id };
}

describe("POST /api/corpus/finalize when its claim is taken over mid-export", () => {
  let originalCwd: string;
  let workDir: string;

  beforeEach(async () => {
    await cleanDatabase();
    originalCwd = process.cwd();
    workDir = await mkdtemp(path.join(tmpdir(), "corpus-takeover-"));
    process.chdir(workDir);
  });

  afterEach(async () => {
    exportStarted.hook = null;
    process.chdir(originalCwd);
    await rm(workDir, { recursive: true, force: true });
  });

  afterAll(async () => {
    await cleanDatabase();
    await prisma.$disconnect();
  });

  it("answers 409, writes no audit row and leaves the new owner's claim alone", async () => {
    const { tenantId, userId } = await tenantWithAdmin();
    const version = await prisma.corpusVersion.create({
      data: { tenantId, version: 1, status: "collecting", sampleCount: 0, collectionStart: new Date() },
    });
    const newOwnersClaim = new Date("2026-11-30T12:00:00.000Z");
    exportStarted.hook = async () => {
      await prisma.corpusVersion.update({ where: { id: version.id }, data: { finalizingSince: newOwnersClaim } });
    };

    const res = await finalize(
      new NextRequest("http://localhost/api/corpus/finalize", {
        method: "POST",
        headers: createTenantHeaders(tenantId, userId),
        body: JSON.stringify({ version: 1 }),
      })
    );

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Corpus finalize in progress",
      message: "Version 1 was taken over by another finalize",
    });
    expect(await prisma.corpusVersion.findUniqueOrThrow({ where: { id: version.id } })).toMatchObject({
      status: "finalizing",
      finalizingSince: newOwnersClaim,
    });
    expect(await prisma.auditLog.count({ where: { action: "corpus.version.finalize" } })).toBe(0);
  });
});
