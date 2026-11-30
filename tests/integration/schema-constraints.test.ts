import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import {
  cleanDatabase,
  createTestAgent,
  createTestCase,
  createTestDetection,
  createTestTenant,
} from "../helpers/db";
import { db } from "@/lib/db";
import { agents, cases, contentReleases, detections, tenants } from "@/lib/db/schema";
import { isUniqueViolation } from "@/lib/db/errors";

/**
 * Database constraints and defaults the schema (`lib/db/schema.ts`) declares and the routes rely on
 * without checking themselves. These exercise the schema, not a route: route behavior is
 * tested against the handlers in the other files.
 */
describe("schema constraints (real database)", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });

  afterAll(async () => {
    await cleanDatabase();
  });

  it("puts a new agent in the prod ring", async () => {
    const tenant = await createTestTenant();

    const [agent] = await db
      .insert(agents)
      .values({ tenantId: tenant.id, enrollmentId: "agent-default-ring", lastSeen: new Date() })
      .returning();

    expect(agent.ring).toBe("prod");
  });

  it("keeps enrollment ids unique across tenants", async () => {
    const tenant1 = await createTestTenant();
    const tenant2 = await createTestTenant();
    await createTestAgent(tenant1.id, "duplicate-agent");

    await expect(
      db.insert(agents).values({ tenantId: tenant2.id, enrollmentId: "duplicate-agent", lastSeen: new Date() })
    ).rejects.toSatisfy(isUniqueViolation);
  });

  it("keeps a detection's ingest id unique per agent while allowing any number without one", async () => {
    const tenant = await createTestTenant();
    const firstAgent = await createTestAgent(tenant.id);
    const secondAgent = await createTestAgent(tenant.id);
    const key = "b9628fc1-2134-4d4d-bbe6-83fdd1929d7a";
    const data = {
      tenantId: tenant.id,
      timestamp: new Date(),
      technique: "T1059",
      severity: "medium",
      event: {},
      meta: {},
    };

    await db.insert(detections).values({ ...data, agentId: firstAgent.id, ingestId: key });
    await expect(
      db.insert(detections).values({ ...data, agentId: firstAgent.id, ingestId: key })
    ).rejects.toSatisfy(isUniqueViolation);
    await db.insert(detections).values({ ...data, agentId: secondAgent.id, ingestId: key });
    await db.insert(detections).values({ ...data, agentId: firstAgent.id });
    await db.insert(detections).values({ ...data, agentId: firstAgent.id });
  });

  it("keeps one content release per tenant, ring and version, active by default", async () => {
    const tenant = await createTestTenant();
    const release = {
      tenantId: tenant.id,
      ring: "canary_0",
      releaseVersion: 1,
      manifestUrl: "https://example.com/manifest-v1.json",
      manifestSha256: "a".repeat(64),
      releasedAt: new Date(),
    };

    const [created] = await db.insert(contentReleases).values(release).returning();
    expect(created.status).toBe("active");
    await expect(
      db.insert(contentReleases).values({ ...release, manifestSha256: "b".repeat(64) })
    ).rejects.toSatisfy(isUniqueViolation);
  });

  it("deletes a tenant's agents, detections and cases with the tenant", async () => {
    const tenant = await createTestTenant();
    const agent = await createTestAgent(tenant.id);
    await createTestDetection(tenant.id, agent.id);
    await createTestCase(tenant.id);

    await db.delete(tenants).where(eq(tenants.id, tenant.id));

    expect(await db.$count(agents, eq(agents.tenantId, tenant.id))).toBe(0);
    expect(await db.$count(detections, eq(detections.tenantId, tenant.id))).toBe(0);
    expect(await db.$count(cases, eq(cases.tenantId, tenant.id))).toBe(0);
  });
});
