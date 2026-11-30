import { describe, expect, it } from "vitest";
import { parseCsv } from "@/lib/ioc/csv";
import { normalizeAddress } from "@/lib/ioc/feed";
import { buildFeedFromMisp } from "@/lib/ioc/misp";
import { buildIocStage } from "@/lib/ioc/stage";
import { buildFeedFromStix } from "@/lib/ioc/stix";

/**
 * Edge cases of the IOC source parsers, pinned before their functions were split into steps
 * (issues #52 and #62): each parses untrusted feed text, so every cut and refusal stays as it was.
 */

const isPublicSuffix = (name: string) => name === "com";

describe("parseCsv at the edges of RFC 4180", () => {
  it("keeps a quote that does not open a field as a literal character", () => {
    expect(parseCsv('a"b,c\n').records[0].fields).toEqual(['a"b', "c"]);
  });

  it("appends what follows a closing quote to the same field", () => {
    expect(parseCsv('"a"b,c\n').records[0].fields).toEqual(["ab", "c"]);
  });

  it("keeps a quote after a closed quoted field as a literal character", () => {
    expect(parseCsv('"a""b"x"y\n').records[0].fields).toEqual(['a"bx"y']);
  });

  it("keeps a lone carriage return inside a field", () => {
    expect(parseCsv("a\rb,c\n").records[0].fields).toEqual(["a\rb", "c"]);
  });

  it("counts the lines of comments and blank lines in the record numbers", () => {
    expect(parseCsv("# one\n\n# three\na\n\nb\n").records.map((r) => r.line)).toEqual([4, 6]);
  });

  it("treats a # after a comma or inside quotes as data", () => {
    expect(parseCsv('a,"#b"\n').records[0].fields).toEqual(["a", "#b"]);
  });

  it("reports the text an unterminated quote swallowed and the line its record began on", () => {
    const { records, fault } = parseCsv('a\nb,"c\nd');
    expect(records.map((r) => r.fields)).toEqual([["a"]]);
    expect(fault).toEqual({ line: 2, text: "c\nd" });
  });

  it("drops only a byte-order mark at the very start", () => {
    expect(parseCsv("﻿a\n﻿b\n").records.map((r) => r.fields)).toEqual([["a"], ["﻿b"]]);
  });

  it("reads an empty text as no record", () => {
    expect(parseCsv("")).toEqual({ records: [] });
  });
});

describe("normalizeAddress on IPv6 forms", () => {
  const norm = (a: string) => {
    const r = normalizeAddress(a);
    return r.ok ? r.address : r.reason;
  };

  it("reads an embedded IPv4 tail that is not a mapped address as two groups", () => {
    expect(norm("64:ff9b::192.0.2.1")).toBe("64:ff9b::c000:201");
  });

  it("reads eight groups with no `::`, and a `::` at either end", () => {
    expect(norm("1:2:3:4:5:6:7:8")).toBe("1:2:3:4:5:6:7:8");
    expect(norm("1:2:3:4:5:6:7::")).toBe("1:2:3:4:5:6:7:0");
    expect(norm("::2:3:4:5:6:7:8")).toBe("0:2:3:4:5:6:7:8");
  });

  it("compresses the longest zero run, the first of equal ones, and never a single zero", () => {
    expect(norm("1:0:0:2:0:0:0:3")).toBe("1:0:0:2::3");
    expect(norm("1:0:0:2:0:0:3:4")).toBe("1::2:0:0:3:4");
    expect(norm("1:0:2:3:4:5:6:7")).toBe("1:0:2:3:4:5:6:7");
    expect(norm("2001:db8::")).toBe("2001:db8::");
  });

  it("refuses a mapped loopback written in hex, and trims surrounding space", () => {
    expect(norm("::ffff:7f00:1")).toBe("unusable_address");
    expect(norm("  2001:db8::1  ")).toBe("2001:db8::1");
  });
});

describe("buildFeedFromStix at the edges", () => {
  const NOW = new Date("2026-10-30T12:00:00Z");
  const build = (...objects: unknown[]) =>
    buildFeedFromStix({ feed: "lab", json: JSON.stringify({ type: "bundle", objects }), now: NOW, isPublicSuffix });

  it("lists an unreadable valid_from with the field name, and checks valid_until first", () => {
    const r = build(
      { type: "indicator", pattern: "[ipv4-addr:value = '203.0.113.1']", valid_from: 12 },
      { type: "indicator", pattern: "[ipv4-addr:value = '203.0.113.2']", valid_until: "2026-01-01T00:00:00Z", valid_from: "x" },
    );
    expect(r.rejected.map((x) => [x.reason, x.value])).toEqual([
      ["bad_stix", "valid_from: 12"],
      ["expired", "[ipv4-addr:value = '203.0.113.2']"],
    ]);
  });

  it("names a pattern-less indicator by its id, and refuses before reading the lifetime", () => {
    const r = build(
      { type: "indicator", id: "indicator--9", pattern: 5 },
      { type: "indicator", pattern: "[ipv4-addr:value = '203.0.113.3']", pattern_type: "sigma", valid_until: "bad" },
      { type: "indicator", pattern: "[ipv4-addr:value = '203.0.113.4']", revoked: true, valid_until: "bad" },
    );
    expect(r.rejected.map((x) => [x.reason, x.value])).toEqual([
      ["bad_stix", "indicator--9"],
      ["unsupported_pattern", "[ipv4-addr:value = '203.0.113.3']"],
      ["revoked", "[ipv4-addr:value = '203.0.113.4']"],
    ]);
  });

  it("refuses a CIDR range on an IPv6 value too, and takes a pattern with surrounding space", () => {
    const r = build(
      { type: "indicator", pattern: "[ipv6-addr:value = '2001:db8::/32']" },
      { type: "indicator", pattern: "  [ domain-name:value='evil.example.org' ]  " },
    );
    expect(r.rejected.map((x) => x.reason)).toEqual(["unsupported_pattern"]);
    expect(r.text).toBe("domain:evil.example.org\n");
  });

  it("refuses an envelope whose type is not a bundle", () => {
    expect(() =>
      buildFeedFromStix({ feed: "lab", json: JSON.stringify({ type: "x", objects: [] }), now: NOW, isPublicSuffix }),
    ).toThrow('the source is a "x", not a STIX bundle');
  });
});

describe("buildFeedFromMisp at the edges", () => {
  const build = (json: unknown) => buildFeedFromMisp({ feed: "lab", json: JSON.stringify(json), isPublicSuffix });

  it("numbers attributes across events, skips an object that is not a record, and counts every attribute", () => {
    const r = build({
      response: [
        { Event: { Attribute: [{ type: "md5", value: "x" }], Object: ["junk", { Attribute: [{ type: "ip-src", value: "203.0.113.9", to_ids: "0" }] }] } },
        { Event: { Attribute: [7, { type: "ip-dst", value: " 203.0.113.8 ", to_ids: 1 }] } },
      ],
    });
    expect(r.rejected.map((x) => [x.line, x.reason, x.value])).toEqual([
      [1, "unknown_kind", "md5: x"],
      [2, "not_for_detection", "203.0.113.9"],
      [3, "bad_misp", "attribute without a type and a value"],
    ]);
    expect(r.text).toBe("ip:203.0.113.8\n");
    expect(r.read).toBe(4);
  });

  it("refuses a deleted attribute before judging its kind or its detection flag", () => {
    const r = build({ Event: { Attribute: [{ type: "md5", value: "x", deleted: "true", to_ids: false }] } });
    expect(r.rejected.map((x) => x.reason)).toEqual(["deleted"]);
  });

  it("throws for JSON that is not an event, and for an export with no event in it", () => {
    expect(() => buildFeedFromMisp({ feed: "lab", json: "{", isPublicSuffix })).toThrow("the source is not JSON");
    expect(() => build({ response: [] })).toThrow(/holds no MISP event/);
    expect(() => build(3)).toThrow(/holds no MISP event/);
  });
});

describe("buildIocStage refusals", () => {
  const plain = (text: string) => ({ format: "plain" as const, text });

  it("says a bad version is the caller's mistake, after the feed was built", () => {
    const r = buildIocStage({ feed: "lab", version: "two words", source: plain("ip:203.0.113.9"), isPublicSuffix });
    expect(r).toEqual({ ok: false, error: 'invalid feed version: "two words"' });
  });

  it("reports the empty-feed refusal with the read and rejected counts", () => {
    const r = buildIocStage({ feed: "lab", source: plain("ip:127.0.0.1\n# c\nip:0.0.0.0"), isPublicSuffix });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.startsWith("No indicator survived (2 read, 2 rejected).")).toBe(true);
  });

  it("lets an error that is not the caller's mistake through", () => {
    const thrower = () => {
      throw new TypeError("checker broke");
    };
    expect(() => buildIocStage({ feed: "lab", source: plain("domain:evil.example.org"), isPublicSuffix: thrower })).toThrow(TypeError);
  });

  it("judges a STIX source's lifetime against the given instant", () => {
    const json = JSON.stringify({ type: "bundle", objects: [{ type: "indicator", pattern: "[ipv4-addr:value = '203.0.113.9']", valid_until: "2026-06-01T00:00:00Z" }] });
    const before = buildIocStage({ feed: "lab", source: { format: "stix", json }, now: new Date("2026-05-01T00:00:00Z"), isPublicSuffix });
    const after = buildIocStage({ feed: "lab", source: { format: "stix", json }, now: new Date("2026-07-01T00:00:00Z"), isPublicSuffix });
    expect(before.ok).toBe(true);
    expect(after.ok).toBe(false);
  });
});
