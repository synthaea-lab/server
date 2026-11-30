import { describe, expect, it } from "vitest";
import { commandMatches, PAGE_COMMANDS } from "@/lib/ui/commands";

const labels = (typed: string) => PAGE_COMMANDS.filter((command) => commandMatches(command, typed)).map((command) => command.label);

describe("commandMatches", () => {
  it("offers every command before anything is typed", () => {
    expect(labels("")).toHaveLength(PAGE_COMMANDS.length);
  });
  it("needs every typed word in the label, in any order and case", () => {
    expect(labels("HUNT new")).toEqual(["New hunt"]);
    expect(labels("cases closed")).toEqual(["Closed cases"]);
    expect(labels("nothing like this")).toEqual([]);
  });
  it("reaches every sidebar page", () => {
    expect(labels("hosts")).toContain("Hosts");
    expect(labels("notifications")).toContain("Notifications");
  });
});
