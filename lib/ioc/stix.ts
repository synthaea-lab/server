/**
 * STIX 2.1 source for the IOC feed builder (issue #60).
 *
 * Reads a STIX bundle (or a TAXII envelope: an object with an `objects` array) and hands the
 * indicators it can express to {@link buildFeedFromLines}, so a STIX feed goes through the same
 * normalisation, device rules and public-suffix gate as a plain or CSV one and yields the same
 * bytes for the same indicators.
 *
 * The engine matches one value per line, so only an `indicator` whose pattern is a single
 * comparison on one of these is taken:
 *
 *   [file:hashes.'SHA-256' = '<hex>']   [ipv4-addr:value = '<addr>']
 *   [ipv6-addr:value = '<addr>']        [domain-name:value = '<name>']
 *
 * Anything else (AND, OR, FOLLOWEDBY, IN, LIKE, MATCHES, a qualifier such as WITHIN, a CIDR range,
 * another property, another `pattern_type`) is counted as `unsupported_pattern` and listed, not
 * guessed at: reading half of an `OR` would publish an indicator the feed never claimed.
 *
 * Lifetime is applied at build time against the `now` the caller passes: a `revoked` indicator, one
 * whose `valid_until` has passed and one whose `valid_from` is still ahead are refused with their
 * own reasons. The device has no expiry, so the file is a snapshot: an indicator that expires after
 * the build stays loaded until the next release replaces the file.
 *
 * Rejections carry the 1-based position of the object in `objects` in place of a line number.
 * Objects that are not indicators (malware, relationships, ...) are ignored and not counted.
 *
 * Pure: no I/O, the clock is a parameter.
 */

import {
  assertFeedSource,
  buildFeedFromLines,
  refusedLine,
  type FeedInput,
  type FeedResult,
  type Refusal,
  type SourceLine,
} from "@/lib/ioc/feed";
import { isRecord, parseJsonSource } from "@/lib/ioc/json-source";

export interface StixFeedInput extends Omit<FeedInput, "text" | "defaultKind"> {
  /** The bundle's JSON text. */
  json: string;
  /** The instant lifetimes are judged against. */
  now: Date;
}

const PATTERN =
  /^\[\s*(file:hashes\.'SHA-256'|ipv4-addr:value|ipv6-addr:value|domain-name:value)\s*=\s*'((?:[^'\\]|\\.)*)'\s*\]$/;

const KIND_OF: Record<string, "sha256" | "ip" | "domain"> = {
  "file:hashes.'SHA-256'": "sha256",
  "ipv4-addr:value": "ip",
  "ipv6-addr:value": "ip",
  "domain-name:value": "domain",
};

/** The lifetime fields, in the order they are judged, and when an instant falls outside each. */
const LIFETIME_BOUNDS = [
  { field: "valid_until", reason: "expired", isOutside: (at: number, now: number) => at <= now },
  { field: "valid_from", reason: "not_yet_valid", isOutside: (at: number, now: number) => at > now },
] as const;

type Indicator = Record<string, unknown>;

/** STIX string escapes: only `\'` and `\\` mean anything inside a quoted value. */
function unescapeStix(value: string): string {
  return value.replace(/\\(['\\])/g, "$1");
}

/**
 * The `objects` of a bundle.
 *
 * @throws RangeError for text that is not a bundle (not JSON, no `objects` array, another `type`).
 */
function bundleObjects(json: string): unknown[] {
  const parsed = parseJsonSource(json);
  if (!isRecord(parsed) || !Array.isArray(parsed.objects)) {
    throw new RangeError("the source is not a STIX bundle (no `objects` array)");
  }
  if (parsed.type !== undefined && parsed.type !== "bundle") {
    throw new RangeError(`the source is a ${JSON.stringify(parsed.type)}, not a STIX bundle`);
  }
  return parsed.objects;
}

function isIndicator(object: unknown): object is Indicator {
  return isRecord(object) && object.type === "indicator";
}

/** One indicator as a source line: `kind:value`, or why it was refused. */
function indicatorLine(line: number, indicator: Indicator, now: Date): SourceLine {
  const pattern = indicator.pattern;
  if (typeof pattern !== "string") return refusedLine(line, "bad_stix", String(indicator.id ?? "indicator without a pattern"));
  const refusal = indicatorRefusal(indicator, pattern, now);
  if (refusal !== null) return refusedLine(line, refusal.reason, refusal.value);
  return patternLine(line, pattern);
}

/** Why an indicator is not taken whatever its pattern says (its language, revocation, lifetime), or null. */
function indicatorRefusal(indicator: Indicator, pattern: string, now: Date): Refusal | null {
  if (indicator.pattern_type !== undefined && indicator.pattern_type !== "stix") return { reason: "unsupported_pattern", value: pattern };
  if (indicator.revoked === true) return { reason: "revoked", value: pattern };
  return lifetimeRefusal(indicator, pattern, now);
}

/** The first lifetime field that cannot be read, or that `now` falls outside of, or null. */
function lifetimeRefusal(indicator: Indicator, pattern: string, now: Date): Refusal | null {
  for (const bound of LIFETIME_BOUNDS) {
    const raw = indicator[bound.field];
    if (raw === undefined) continue;
    const at = typeof raw === "string" ? Date.parse(raw) : NaN;
    if (Number.isNaN(at)) return { reason: "bad_stix", value: `${bound.field}: ${String(raw)}` };
    if (bound.isOutside(at, now.getTime())) return { reason: bound.reason, value: pattern };
  }
  return null;
}

/** The `kind:value` a single-comparison pattern stands for, or its refusal. */
function patternLine(line: number, pattern: string): SourceLine {
  const match = PATTERN.exec(pattern.trim());
  if (match === null) return refusedLine(line, "unsupported_pattern", pattern);
  const kind = KIND_OF[match[1]];
  const value = unescapeStix(match[2]).trim();
  // A CIDR range is a different indicator from its network address: never narrow it silently.
  if (kind === "ip" && value.includes("/")) return refusedLine(line, "unsupported_pattern", pattern);
  return { line, text: `${kind}:${value}` };
}

/**
 * Builds one feed file from a STIX bundle.
 *
 * @throws RangeError for an invalid feed name, a source over `MAX_FEED_TEXT_BYTES`, or text
 *   that is not a bundle (not JSON, or no `objects` array).
 */
export function buildFeedFromStix(input: StixFeedInput): FeedResult {
  assertFeedSource(input.feed, input.json);
  const lines = bundleObjects(input.json).flatMap((object, index) =>
    isIndicator(object) ? [indicatorLine(index + 1, object, input.now)] : [],
  );
  return buildFeedFromLines({ ...input, defaultKind: undefined }, lines);
}
