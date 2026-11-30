import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { provisionTenant } from "@/lib/access/tenant-provisioning";
import { db } from "@/lib/db";
import {
  agentHealth,
  agents,
  auditLogs,
  authInvitation,
  authOrganization,
  authUser,
  authVerification,
  binaryReleases,
  caseNarratives,
  cases,
  contentReleases,
  corpusSamples,
  corpusVersions,
  decoyTokens,
  detections,
  fleetCases,
  huntRuns,
  hunts,
  tenants,
} from "@/lib/db/schema";

// The Prisma client goes when the last test stops importing it.
const prisma = new PrismaClient();
export { prisma };

/**
 * The tables cleared between tests, children before their parents so no foreign key refuses a
 * delete. The tables not listed cascade from one that is: a tenant's or an agent's rows, and a
 * user's sessions, accounts and memberships (console authentication, #810).
 */
const TABLES_IN_DELETE_ORDER = [
  huntRuns,
  hunts,
  auditLogs,
  caseNarratives,
  cases,
  detections,
  fleetCases,
  corpusSamples,
  corpusVersions,
  contentReleases,
  binaryReleases,
  agentHealth,
  decoyTokens,
  agents,
  tenants,
  authVerification,
  authInvitation,
  authUser,
  authOrganization,
];

/**
 * Deletes every row of the test database. Not in a transaction: tests spy on `db.transaction`,
 * and clearing the database must not depend on what they make it do.
 */
export async function cleanDatabase() {
  for (const table of TABLES_IN_DELETE_ORDER) await db.delete(table);
}

/**
 * Creates a test tenant with a unique name, through the same `provisionTenant` production
 * code creates one with (#821) — so a test exercises the real pairing (a matching
 * `Organization` row, and `owner` as its `Member`) instead of a bare `Tenant` row a real
 * sign-in's `setActiveOrganization` would refuse.
 */
export async function createTestTenant(
  name?: string,
  owner?: { userId: string; role?: string }
) {
  // Not `Date.now()`: two tenants made in the same millisecond must differ.
  return provisionTenant(db, name || `Test Tenant ${randomUUID()}`, owner);
}

/**
 * Creates a test agent enrolled to a tenant.
 */
export async function createTestAgent(
  tenantId: string,
  enrollmentId?: string,
  overrides?: Partial<{
    ring: string;
    hostname: string;
    version: string;
    lastSeen: Date;
  }>
) {
  const [agent] = await db
    .insert(agents)
    .values({
      tenantId,
      // A random suffix, not `Date.now()`: `enrollment_id` is unique, and two agents
      // created back to back share a millisecond on a fast runner (a flaky
      // `tenancy.test.ts` on CI's first run of the server suite, #552).
      enrollmentId: enrollmentId || `agent-test-${randomUUID()}`,
      hostname: overrides?.hostname || "test-host",
      version: overrides?.version || "0.1.0",
      ring: overrides?.ring || "prod",
      lastSeen: overrides?.lastSeen || new Date(),
    })
    .returning();
  return agent;
}

/**
 * Creates a test detection.
 */
export async function createTestDetection(
  tenantId: string,
  agentId: string,
  overrides?: Partial<{
    technique: string;
    severity: string;
    timestamp: Date;
    caseId: string | null;
    event: Record<string, unknown>;
    meta: Record<string, unknown>;
  }>
) {
  const [detection] = await db
    .insert(detections)
    .values({
      tenantId,
      agentId,
      caseId: overrides?.caseId,
      timestamp: overrides?.timestamp || new Date(),
      technique: overrides?.technique || "T1059.001",
      severity: overrides?.severity || "high",
      event: overrides?.event || { test: "data" },
      meta: overrides?.meta || { test: "meta" },
    })
    .returning();
  return detection;
}

/**
 * Creates a test case narrative.
 */
export async function createTestCaseNarrative(
  tenantId: string,
  caseId: string,
  overrides?: Partial<{
    narrative: string;
    citations: Array<{ detectionId: string; claim: string }>;
    generatedAt: Date;
    generatedBy: string;
  }>
) {
  const [caseNarrative] = await db
    .insert(caseNarratives)
    .values({
      tenantId,
      caseId,
      narrative: overrides?.narrative || "Test narrative.",
      citations: overrides?.citations || [],
      model: "test-model",
      provider: "self-hosted",
      promptVersion: 1,
      generatedBy: overrides?.generatedBy || "system:test",
      generatedAt: overrides?.generatedAt || new Date(),
    })
    .returning();
  return caseNarrative;
}

/**
 * Creates a test case.
 */
export async function createTestCase(
  tenantId: string,
  overrides?: Partial<{
    title: string;
    severity: string;
    status: string;
  }>
) {
  const [testCase] = await db
    .insert(cases)
    .values({
      tenantId,
      title: overrides?.title || "Test Case",
      description: "Test case description",
      severity: overrides?.severity || "high",
      status: overrides?.status || "open",
    })
    .returning();
  return testCase;
}

/**
 * Creates a user and a tenant it is a member of with `role`: the identity a console session
 * forwards to a tenant-scoped route (`x-tenant-id`/`x-user-id`), with the `Member` row
 * `requireTenantAdmin` checks.
 */
export async function createTestMember(role = "owner") {
  const [user] = await db
    .insert(authUser)
    .values({ id: randomUUID(), email: `${randomUUID()}@example.com`, name: "Test User" })
    .returning();
  const tenant = await createTestTenant(undefined, { userId: user.id, role });
  return { tenantId: tenant.id, userId: user.id };
}
