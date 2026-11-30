import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, ilike, sql } from "drizzle-orm";
import { cleanDatabase, createTestAgent, createTestTenant } from "../helpers/db";
import { db } from "@/lib/db";
import { agentHealth, auditLogs, cases, commonSetSnapshots, tenants } from "@/lib/db/schema";
import { recordAudit } from "@/lib/audit";
import { limitTransactionTime, takeTransactionLock, tryTransactionLock } from "@/lib/db/locks";
import { containsPattern, isForeignKeyViolation, isStatementTimeout, isUniqueViolation } from "@/lib/db/errors";

/**
 * What the schema makes explicit (lib/db/schema.ts): uuid ids, `updated_at`, `bigint` counters,
 * `bytea` as a `Buffer`; and what the lib/db helpers promise their callers: audit rows inside the
 * caller's transaction, advisory locks, transaction time limits, the refusals read from the
 * SQLSTATE, and `containsPattern`.
 */
describe("the Drizzle client: generated values, types, transactions and the lib/db helpers", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });
  afterAll(async () => {
    await cleanDatabase();
  });

  it("gives a new row a uuid", async () => {
    const [row] = await db.insert(tenants).values({ name: "Drizzle tenant" }).returning();
    expect(row.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const stored = await db.query.tenants.findFirst({ where: eq(tenants.id, row.id) });
    expect(stored?.name).toBe("Drizzle tenant");
  });

  it("stamps updated_at on insert and on every update", async () => {
    const tenant = await createTestTenant();
    const [created] = await db.insert(cases).values({ tenantId: tenant.id, title: "t", severity: "low", status: "open" }).returning();
    expect(created.updatedAt).toBeInstanceOf(Date);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const [updated] = await db.update(cases).set({ status: "resolved" }).where(eq(cases.id, created.id)).returning();
    expect(updated.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime());
  });

  it("reads 64-bit counters as bigint, past 2^53, and timestamps as Date", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id);
    const big = BigInt("9007199254740993");
    await db.insert(agentHealth).values({
      agentId: agent.id,
      tenantId: tenant.id,
      beaconAt: new Date(),
      receivedAt: new Date(),
      agentVersion: "0.1.0",
      spoolBytes: big,
      spoolDropped: BigInt(0),
      enrichDropped: BigInt(0),
      sensors: [],
    });
    const row = await db.query.agentHealth.findFirst({ where: eq(agentHealth.agentId, agent.id) });
    expect(row?.spoolBytes).toBe(big);
    expect(row?.beaconAt).toBeInstanceOf(Date);
  });

  it("writes and reads bytea as a Buffer", async () => {
    const tenant = await createTestTenant();
    const bytes = Buffer.from([0, 1, 2, 250, 255]);
    await db.insert(commonSetSnapshots).values({
      tenantId: tenant.id,
      builtAt: new Date(),
      hostsCovered: 1,
      minHosts: 1,
      entryCount: 0,
      sha256: "0".repeat(64),
      size: bytes.length,
      manifest: {},
      artifact: bytes,
    });
    const stored = await db.query.commonSetSnapshots.findFirst({ where: eq(commonSetSnapshots.tenantId, tenant.id) });
    expect(stored?.artifact).toBeInstanceOf(Buffer);
    expect(stored?.artifact.equals(bytes)).toBe(true);
  });

  it("writes an audit row inside a Drizzle transaction, and rolls it back with the change", async () => {
    const tenant = await createTestTenant();
    await db.delete(auditLogs);
    await expect(
      db.transaction(async (tx) => {
        await tx.update(tenants).set({ name: "renamed" }).where(eq(tenants.id, tenant.id));
        await recordAudit(tx, { tenantId: tenant.id, userId: "u", action: "tenant.create", resource: `tenants/${tenant.id}` });
        throw new Error("abort");
      })
    ).rejects.toThrow("abort");
    expect(await db.$count(auditLogs)).toBe(0);
    const stored = await db.query.tenants.findFirst({ where: eq(tenants.id, tenant.id) });
    expect(stored).toBeDefined();
    expect(stored?.name).not.toBe("renamed");
  });

  it("takes a transaction lock once, and bounds a transaction's statements", async () => {
    const held = await db.transaction(async (outer) => {
      const first = await tryTransactionLock(outer, 42, "tenant-a");
      const second = await db.transaction((inner) => tryTransactionLock(inner, 42, "tenant-a"));
      return [first, second];
    });
    expect(held).toEqual([true, false]);
    const failure = await db
      .transaction(async (tx) => {
        await limitTransactionTime(tx, 50);
        await tx.execute(sql`select pg_sleep(0.5)`);
      })
      .catch((error: Error) => error);
    // Drizzle wraps the database's error; the cause is PostgreSQL's own.
    expect(String((failure as Error).cause)).toMatch(/statement timeout/);
    expect(isStatementTimeout(failure)).toBe(true);

    // Idle between two statements past the limit (the server busy elsewhere, a lock held): the
    // database ends the whole transaction.
    const idle = await db
      .transaction(async (tx) => {
        await limitTransactionTime(tx, 100);
        await new Promise((resolve) => setTimeout(resolve, 400));
        await tx.execute(sql`select 1`);
      })
      .catch((error: Error) => error);
    expect(idle).toBeInstanceOf(Error);
  });

  it("waits for a transaction lock another transaction holds, up to the time limit", async () => {
    const waited = await db.transaction(async (outer) => {
      await takeTransactionLock(outer, 42, "tenant-b");
      return db
        .transaction(async (inner) => {
          await limitTransactionTime(inner, 100);
          await takeTransactionLock(inner, 42, "tenant-b");
        })
        .catch((error: unknown) => error);
    });
    expect(isStatementTimeout(waited)).toBe(true);
    const free = await db.transaction(async (tx) => {
      await takeTransactionLock(tx, 42, "tenant-b");
      return tryTransactionLock(tx, 42, "tenant-c");
    });
    expect(free).toBe(true);
  });

  it("reads a unique and a foreign-key refusal through Drizzle's wrapper", async () => {
    const tenant = await createTestTenant();
    const unique = await db.insert(tenants).values({ id: tenant.id, name: "again" }).catch((error: unknown) => error);
    expect(isUniqueViolation(unique)).toBe(true);
    expect(isForeignKeyViolation(unique)).toBe(false);
    const orphan = await db
      .insert(cases)
      .values({ tenantId: "no-such-tenant", title: "t", severity: "low", status: "open" })
      .catch((error: unknown) => error);
    expect(isForeignKeyViolation(orphan)).toBe(true);
  });

  it("matches a text anywhere, case-insensitively, with LIKE's wildcards taken literally", async () => {
    const tenant = await createTestTenant();
    for (const title of ["100% CPU on web-01", "100 on web-01", "a_b"]) {
      await db.insert(cases).values({ tenantId: tenant.id, title, severity: "low", status: "open" });
    }
    const titles = async (text: string) =>
      (await db.select({ title: cases.title }).from(cases).where(ilike(cases.title, containsPattern(text)))).map((r) => r.title);
    expect(await titles("100% cpu")).toEqual(["100% CPU on web-01"]);
    expect(await titles("a_b")).toEqual(["a_b"]);
  });
});
