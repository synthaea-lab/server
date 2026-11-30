import { describe, expect, it } from "vitest";
import { formatAge, formatTime } from "@/lib/ui/time";

describe("formatTime", () => {
  it("writes a time in UTC, whatever the machine's zone or locale", () => {
    expect(formatTime(new Date("2026-10-15T14:03:59.123Z"))).toBe("2026-10-15 14:03 UTC");
  });
});

describe("formatAge", () => {
  const now = new Date("2026-10-15T12:00:00Z");
  const before = (ms: number) => new Date(now.getTime() - ms);

  it("says just now under a minute, and for a moment ahead of the clock", () => {
    expect(formatAge(before(59_000), now)).toBe("just now");
    expect(formatAge(before(-5_000), now)).toBe("just now");
  });
  it("counts whole minutes, hours, then days", () => {
    expect(formatAge(before(4 * 60_000 + 59_000), now)).toBe("4 min ago");
    expect(formatAge(before(3 * 3_600_000), now)).toBe("3 h ago");
    expect(formatAge(before(12 * 86_400_000), now)).toBe("12 d ago");
  });
});
