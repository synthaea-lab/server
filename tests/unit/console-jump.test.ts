import { describe, expect, it } from "vitest";
import { JUMP_QUERY_MAX, jumpQuery } from "@/lib/console/jump";

describe("jumpQuery", () => {
  it("trims what was typed and bounds it", () => {
    expect(jumpQuery("  fin-ws ")).toBe("fin-ws");
    expect(jumpQuery("x".repeat(500))).toHaveLength(JUMP_QUERY_MAX);
  });
  it("is null when there is nothing to look for", () => {
    expect(jumpQuery(null)).toBeNull();
    expect(jumpQuery("   ")).toBeNull();
  });
});
