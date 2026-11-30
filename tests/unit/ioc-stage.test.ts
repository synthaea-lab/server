import { describe, expect, it } from "vitest";
import { createHash } from "crypto";
import { buildIocStage } from "@/lib/ioc/stage";
import { iocEntryError } from "@/lib/content/publish";

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const HASH = "275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f";
const PLAIN = `# lab\nsha256:${HASH}\nip:203.0.113.9\ndomain:Evil.Example.Org.\n`;
const CSV = `indicator,type\n${HASH},sha256\n203.0.113.9,ip\nevil.example.org,domain\n`;
const FEED_TEXT = `domain:evil.example.org\nip:203.0.113.9\nsha256:${HASH}\n`;

describe("buildIocStage", () => {
  it("builds the feed and lists it as an ioc entry under its own hash", () => {
    const r = buildIocStage({ feed: "lab", source: { format: "plain", text: PLAIN } });
    if (!r.ok) throw new Error(r.error);
    expect(r.artifacts).toHaveLength(1);
    const [a] = r.artifacts;
    expect(a.bytes.toString()).toBe(FEED_TEXT);
    expect(a.entry).toEqual({ path: "ioc/lab.txt", type: "ioc", sha256: sha(FEED_TEXT), size: FEED_TEXT.length });
    expect(r.report.counts).toEqual({ sha256: 1, ip: 1, domain: 1, total: 3 });
  });

  it("gives the same bytes for a CSV source and a plain one with the same indicators", () => {
    const plain = buildIocStage({ feed: "lab", source: { format: "plain", text: PLAIN } });
    const csv = buildIocStage({
      feed: "lab",
      source: { format: "csv", csv: CSV, valueColumn: "indicator", typeColumn: "type" },
    });
    if (!plain.ok || !csv.ok) throw new Error("build failed");
    expect(csv.artifacts[0].entry).toEqual(plain.artifacts[0].entry);
  });

  it("adds ioc/VERSION only when a version is given", () => {
    const without = buildIocStage({ feed: "lab", source: { format: "plain", text: PLAIN } });
    const withV = buildIocStage({ feed: "lab", version: "2026-10-28", source: { format: "plain", text: PLAIN } });
    if (!without.ok || !withV.ok) throw new Error("build failed");
    expect(without.artifacts.map((a) => a.entry.path)).toEqual(["ioc/lab.txt"]);
    expect(withV.artifacts.map((a) => a.entry.path)).toEqual(["ioc/lab.txt", "ioc/VERSION"]);
    expect(withV.artifacts[1].bytes.toString()).toBe("2026-10-28\n");
  });

  it("only ever produces entries the publish check accepts", () => {
    const r = buildIocStage({
      feed: "lab",
      version: "v1",
      source: { format: "plain", text: `${PLAIN}ip:127.0.0.1\nnonsense\ndomain:co.uk\n` },
    });
    if (!r.ok) throw new Error(r.error);
    for (const a of r.artifacts) expect(iocEntryError(a.entry, a.bytes)).toBeNull();
    // The lines the device would skip are dropped and reported, not published.
    expect(r.report.rejectedTotal).toBe(3);
    expect(r.artifacts[0].bytes.toString()).toBe(FEED_TEXT);
  });

  it("refuses a source that leaves no indicator: an empty feed would unload the set", () => {
    const r = buildIocStage({ feed: "lab", source: { format: "plain", text: "<html>502 Bad Gateway</html>\n" } });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain("No indicator survived");
      expect(r.error).toContain("allowEmpty");
    }
  });

  it("publishes an empty feed when that is asked for", () => {
    const r = buildIocStage({ feed: "lab", allowEmpty: true, source: { format: "plain", text: "" } });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.artifacts[0].bytes.length).toBe(0);
  });

  it("says plainly what is wrong with the request rather than throwing", () => {
    const bad = (input: Parameters<typeof buildIocStage>[0]) => {
      const r = buildIocStage(input);
      return r.ok ? "ok" : r.error;
    };
    expect(bad({ feed: "../x", source: { format: "plain", text: PLAIN } })).toContain("invalid feed name");
    expect(bad({ feed: "lab", source: { format: "csv", csv: CSV, valueColumn: "nope" } })).toContain("not in the header");
    expect(bad({ feed: "lab", version: "two words", source: { format: "plain", text: PLAIN } })).toContain("invalid feed version");
  });
});
