import { describe, expect, it } from "vitest";
import { containsPattern, isStatementTimeout } from "@/lib/db/errors";

/** An error as Drizzle throws it: its own message, PostgreSQL's error (with the SQLSTATE) as the cause. */
function drizzleError(code: string): Error {
  return new Error("Failed query: select 1", { cause: Object.assign(new Error("from PostgreSQL"), { code }) });
}

describe("containsPattern", () => {
  it("makes %, _ and the escape character literal, and matches anywhere", () => {
    expect(containsPattern("100%_done\\")).toBe("%100\\%\\_done\\\\%");
  });
});

describe("isStatementTimeout", () => {
  it("reads PostgreSQL's query_canceled through Drizzle's wrapper", () => {
    expect(isStatementTimeout(drizzleError("57014"))).toBe(true);
    expect(isStatementTimeout(drizzleError("42P01"))).toBe(false);
    expect(isStatementTimeout(new Error("canceling statement due to statement timeout"))).toBe(false);
  });
});
