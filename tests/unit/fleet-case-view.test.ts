import { describe, expect, it } from "vitest";
import { describeEntity } from "@/lib/cases/fleet-case-view";

const SHA = "72c31946".padEnd(64, "0");

describe("describeEntity", () => {
  it("shows a hash as its first 12 characters and keeps the whole value for a tooltip", () => {
    expect(describeEntity({ kind: "sha256", key: SHA })).toEqual({
      label: "file 72c319460000…",
      title: SHA,
    });
  });

  it("shows an identity as the account", () => {
    expect(describeEntity({ kind: "identity", key: "alice" })).toEqual({ label: "account alice", title: "alice" });
  });

  it("does not trust a kind it does not know: the key alone, never as markup", () => {
    expect(describeEntity({ kind: "ip", key: "10.0.0.1" })).toEqual({ label: "ip 10.0.0.1", title: "10.0.0.1" });
  });
});
