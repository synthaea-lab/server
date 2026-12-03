import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { findActiveCasesNamingAgents, findActiveSilentCases, silentCaseDescription } from "@/lib/cases/silent-agent-case";
import { cases } from "@/lib/db/schema";
import { cleanDatabase, createTestTenant } from "../helpers/db";

const lastSeen = new Date("2026-10-19T10:00:00Z");
const description = (enrollmentId: string) => silentCaseDescription({ enrollmentId, lastSeen, createdAt: lastSeen });

async function caseOf(tenantId: string, title: string, enrollmentId: string | null, status = "open") {
  const [created] = await db
    .insert(cases)
    .values({ tenantId, title, description: enrollmentId === null ? null : description(enrollmentId), severity: "high", status })
    .returning();
  return created;
}

describe("silent-agent case lookups", () => {
  beforeEach(async () => {
    await cleanDatabase();
  });
  afterAll(async () => {
    await cleanDatabase();
  });

  describe("findActiveCasesNamingAgents (the cron)", () => {
    it("does not query when there is nothing to look up", async () => {
      const select = vi.spyOn(db, "select");
      expect(await findActiveCasesNamingAgents(db, "t-1", [])).toEqual([]);
      expect(select).not.toHaveBeenCalled();
      select.mockRestore();
    });

    it("finds the tenant's active cases whose title holds an agent id or whose description holds its enrollment mark", async () => {
      const tenant = await createTestTenant();
      const other = await createTestTenant();
      const byTitle = await caseOf(tenant.id, "Lateral movement from a-1", null);
      const byMark = await caseOf(tenant.id, "Agent Silent: web-02", "enr-2", "investigating");
      await caseOf(tenant.id, "Agent Silent: web-03", "enr-2", "resolved");
      await caseOf(tenant.id, "Agent Silent: web-04", "enr-4");
      await caseOf(other.id, "Agent Silent: a-1", "enr-2");

      const found = await findActiveCasesNamingAgents(db, tenant.id, [
        { id: "a-1", enrollmentId: "enr-1" },
        { id: "a-2", enrollmentId: "enr-2" },
      ]);

      expect(found.map((c) => c.id).sort()).toEqual([byTitle.id, byMark.id].sort());
      expect(found.find((c) => c.id === byMark.id)).toEqual({ id: byMark.id, title: byMark.title, description: byMark.description });
    });

    it("matches the agent id as text, not as a pattern", async () => {
      const tenant = await createTestTenant();
      await caseOf(tenant.id, "Agent Silent: aX1", null);
      expect(await findActiveCasesNamingAgents(db, tenant.id, [{ id: "a_1", enrollmentId: "enr-%" }])).toEqual([]);
    });
  });

  describe("findActiveSilentCases (the notifier)", () => {
    it("does not query when there is nothing to look up", async () => {
      const select = vi.spyOn(db, "select");
      expect((await findActiveSilentCases(db, "t-1", [])).size).toBe(0);
      expect(select).not.toHaveBeenCalled();
      select.mockRestore();
    });

    it("keys the tenant's active `Agent Silent:` cases by the enrollment id their description names", async () => {
      const tenant = await createTestTenant();
      const other = await createTestTenant();
      const investigating = await caseOf(tenant.id, "Agent Silent: web-01", "enr-1", "investigating");
      await caseOf(tenant.id, "Agent Silent: web-02", "enr-2", "resolved");
      await caseOf(tenant.id, "Credential dumping on web-03", "enr-3");
      await caseOf(other.id, "Agent Silent: web-04", "enr-4");

      const found = await findActiveSilentCases(db, tenant.id, ["enr-1", "enr-2", "enr-3", "enr-4"]);

      expect(Object.fromEntries(found)).toEqual({ "enr-1": { id: investigating.id } });
    });
  });
});
