import { describe, expect, it, vi } from "vitest";
import {
  DISABLED_CHANNEL,
  enabledChannel,
  PREVIOUS_SECRET_GRACE_MS,
  rotatedSecret,
  updatedSubscription,
} from "@/lib/notify/channel-changes";
import { ownsEveryHunt } from "@/lib/notify/channel-store";

const NOW = new Date("2026-11-30T12:00:00Z");

describe("channel changes", () => {
  it("enabling re-activates the channel and restarts the failure count now", () => {
    expect(enabledChannel(NOW)).toEqual({ status: "active", pauseCountFrom: NOW });
  });

  it("disabling only sets the status", () => {
    expect(DISABLED_CHANNEL).toEqual({ status: "disabled" });
  });

  it("a rotation signs with the new secret and keeps the current one for the grace period", () => {
    const rotated = rotatedSecret({ secretKeyId: "k1", secretSealed: "old" }, { keyId: "k2", sealed: "new" }, NOW);
    expect(rotated).toEqual({
      secretKeyId: "k2",
      secretSealed: "new",
      prevSecretKeyId: "k1",
      prevSecretSealed: "old",
      prevSecretUntil: new Date(NOW.getTime() + PREVIOUS_SECRET_GRACE_MS),
    });
    expect(PREVIOUS_SECRET_GRACE_MS).toBe(24 * 3_600_000);
  });

  it("an update names only the fields it is given", () => {
    expect(updatedSubscription({})).toEqual({});
    expect(updatedSubscription({ events: ["host.degraded"] })).toEqual({ events: ["host.degraded"] });
    expect(updatedSubscription({ huntIds: [], cooldownSeconds: 600 })).toEqual({ huntIds: [], cooldownSeconds: 600 });
  });
});

describe("ownsEveryHunt", () => {
  // Which hunts the count finds is SQL, tested on a database (tests/integration/notify-channel-routes.test.ts).
  const dbCounting = (count: number) => ({ $count: vi.fn().mockResolvedValue(count) });

  it("is true for no hunt, without a query", async () => {
    const db = dbCounting(0);
    expect(await ownsEveryHunt(db as never, "t1", [])).toBe(true);
    expect(db.$count).not.toHaveBeenCalled();
  });

  it("counts the tenant's hunts among the ids, a repeated id once", async () => {
    const db = dbCounting(1);
    expect(await ownsEveryHunt(db as never, "t1", ["h1", "h1"])).toBe(true);
    expect(db.$count).toHaveBeenCalledTimes(1);
  });

  it("is false when one id is not the tenant's", async () => {
    expect(await ownsEveryHunt(dbCounting(1) as never, "t1", ["h1", "h2"])).toBe(false);
  });
});
