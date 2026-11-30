import { describe, expect, it } from "vitest";
import {
  CASE_STATUSES,
  CaseStatusSchema,
  isCaseStatus,
  isPrevalenceKind,
  isRing,
  isSeverity,
  PREVALENCE_KINDS,
  RELEASE_STATUSES,
  RINGS,
  RUN_TRIGGERS,
  SEVERITIES,
} from "@/lib/domain";

/**
 * The unions are the data-model's allowed values written down once. These lock the membership so a
 * value added to the schema without a thought is caught here, and check that each guard and schema
 * reads its own union and nothing else.
 */
describe("domain unions", () => {
  it("hold exactly the data model's values", () => {
    expect(RINGS).toEqual(["canary_0", "canary_1", "canary_2", "prod"]);
    expect(SEVERITIES).toEqual(["low", "medium", "high", "critical"]);
    expect(CASE_STATUSES).toEqual(["open", "investigating", "resolved", "false_positive"]);
    expect(RELEASE_STATUSES).toEqual(["active", "halted", "rolled_back"]);
    expect(PREVALENCE_KINDS).toEqual(["sha256", "image_path", "transition", "domain"]);
    expect(RUN_TRIGGERS).toEqual(["manual", "schedule"]);
  });
});

describe("domain guards", () => {
  it("accept a member and reject a non-member", () => {
    expect(isRing("prod")).toBe(true);
    expect(isRing("staging")).toBe(false);
    expect(isSeverity("critical")).toBe(true);
    expect(isSeverity("fatal")).toBe(false);
    expect(isCaseStatus("investigating")).toBe(true);
    expect(isCaseStatus("archived")).toBe(false);
    expect(isPrevalenceKind("sha256")).toBe(true);
    expect(isPrevalenceKind("md5")).toBe(false);
  });
});

describe("domain schemas", () => {
  it("parse a member and refuse anything else", () => {
    expect(CaseStatusSchema.safeParse("resolved").success).toBe(true);
    expect(CaseStatusSchema.safeParse("reopened").success).toBe(false);
  });
});
