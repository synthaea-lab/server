import { describe, expect, it } from "vitest";
import { ACTIVE_CASE_STATUSES, CASE_STATUSES } from "@/lib/hunt/search";
import {
  caseNamesAgent,
  firstCaseOfEach,
  silentCaseDescription,
  silentCaseTitle,
} from "@/lib/cases/silent-agent-case";

const lastSeen = new Date("2026-10-19T10:00:00Z");
const createdAt = new Date("2026-10-18T09:00:00Z");
const d = (enrollmentId: string) => silentCaseDescription({ enrollmentId, lastSeen, createdAt });

describe("silent-agent case text", () => {
  // These strings are stored in existing cases and searched by both lookups below.
  it("titles the case by host name, or by agent id when the host has none", () => {
    expect(silentCaseTitle({ id: "a-1", hostname: "web-01" })).toBe("Agent Silent: web-01");
    expect(silentCaseTitle({ id: "a-1", hostname: null })).toBe("Agent Silent: a-1");
    expect(silentCaseTitle({ id: "a-1", hostname: "" })).toBe("Agent Silent: a-1");
  });

  it("ends the description with the enrollment id", () => {
    expect(silentCaseDescription({ enrollmentId: "enr-1", lastSeen, createdAt })).toBe(
      "Agent has not sent heartbeat for >5 minutes. Last seen: 2026-10-19T10:00:00.000Z. Enrollment ID: enr-1"
    );
  });
});

describe("silent-agent case text for an agent that never sent a heartbeat", () => {
  it("says so and gives the enrollment time instead of a last-seen time", () => {
    expect(silentCaseDescription({ enrollmentId: "enr-1", lastSeen: null, createdAt })).toBe(
      "Agent has not sent heartbeat for >5 minutes. Last seen: never (enrolled 2026-10-18T09:00:00.000Z). Enrollment ID: enr-1"
    );
  });
});

describe("which cases count as an existing silent-agent case", () => {
  // #83: the cron and the notifier searched `open` only, so a case an analyst had moved to
  // `investigating` stopped suppressing the next run and a new `high` case opened every minute.
  it("counts the non-terminal statuses, not the closed ones", () => {
    expect([...ACTIVE_CASE_STATUSES]).toEqual(["open", "investigating"]);
    // Every status of the case workflow is either active or in this explicit closed list: a new
    // status in `CASE_STATUSES` fails here until somebody decides which it is.
    const closed = ["resolved", "false_positive"];
    const active = new Set<string>(ACTIVE_CASE_STATUSES);
    expect(CASE_STATUSES.filter((st) => !active.has(st))).toEqual(closed);
  });
});

describe("cron: caseNamesAgent", () => {
  const agent = { id: "a-1", enrollmentId: "enr-1" };

  it("matches a case whose title contains the agent id, whatever kind of case it is", () => {
    expect(caseNamesAgent({ id: "c", title: "Lateral movement from a-1", description: null }, agent)).toBe(true);
  });

  it("matches a case whose description contains the enrollment mark", () => {
    expect(caseNamesAgent({ id: "c", title: "Agent Silent: web-01", description: d("enr-1") }, agent)).toBe(true);
    expect(caseNamesAgent({ id: "c", title: "Agent Silent: web-02", description: d("enr-2") }, agent)).toBe(false);
  });

  it("matches by substring, so enr-10's case counts for enr-1 (current behavior)", () => {
    expect(caseNamesAgent({ id: "c", title: "Agent Silent: web-10", description: d("enr-10") }, agent)).toBe(true);
  });
});

describe("notifier: firstCaseOfEach", () => {
  it("keys the cases by enrollment id, takes the first row returned, and skips ids with none", () => {
    const found = firstCaseOfEach(
      [
        { id: "c-first", description: d("enr-1") },
        { id: "c-second", description: d("enr-1") },
        { id: "c-none", description: null },
      ],
      ["enr-1", "enr-2"]
    );
    expect(Object.fromEntries(found)).toEqual({ "enr-1": { id: "c-first" } });
  });

  it("matches by substring, so enr-10's case is found for enr-1 (current behavior)", () => {
    const found = firstCaseOfEach([{ id: "c-10", description: d("enr-10") }], ["enr-1"]);
    expect(Object.fromEntries(found)).toEqual({ "enr-1": { id: "c-10" } });
  });
});
