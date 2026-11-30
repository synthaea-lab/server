import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { cleanDatabase, createTestAgent, createTestTenant, prisma } from "../helpers/db";
import { db } from "@/lib/db";
import { agentHealth, cases, commonSetSnapshots, tenants } from "@/lib/db/schema";

/**
 * The Drizzle client keeps what Prisma did in its client, on the same database: a module moved
 * from one to the other must read and write the same rows (lib/db/schema.ts says what was made
 * explicit). Each test writes with one client and reads with the other.
 */
describe("the Drizzle client and Prisma agree on the rows", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });
  afterAll(async () => {
    await cleanDatabase();
    await prisma.$disconnect();
  });

  it("gives a new row a uuid, as Prisma's @default(uuid()) did", async () => {
    const [row] = await db.insert(tenants).values({ name: "Drizzle tenant" }).returning();
    expect(row.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: row.id } })).name).toBe("Drizzle tenant");
  });

  it("stamps updated_at on insert and on every update, as Prisma's @updatedAt did", async () => {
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
    await prisma.agentHealth.create({
      data: {
        agentId: agent.id,
        tenantId: tenant.id,
        beaconAt: new Date(),
        receivedAt: new Date(),
        agentVersion: "0.1.0",
        spoolBytes: big,
        spoolDropped: BigInt(0),
        enrichDropped: BigInt(0),
        sensors: [],
      },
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
    const viaPrisma = await prisma.commonSetSnapshot.findFirstOrThrow({ where: { tenantId: tenant.id } });
    expect(Buffer.from(viaPrisma.artifact).equals(bytes)).toBe(true);
    const viaDrizzle = await db.query.commonSetSnapshots.findFirst({ where: eq(commonSetSnapshots.tenantId, tenant.id) });
    expect(viaDrizzle?.artifact.equals(bytes)).toBe(true);
  });
});
