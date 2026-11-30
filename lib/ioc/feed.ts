/**
 * IOC feed builder (issue #60).
 *
 * Turns the text of one threat-intelligence feed into the file an agent loads from
 * `<content_root>/ioc/<feed>.txt`: one `sha256:<hex>`, `ip:<address>` or `domain:<name>` per line,
 * normalised, de-duplicated and sorted, so the same input always gives the same bytes (and so the
 * same hash in a content manifest).
 *
 * It applies the rules the device applies at load (`crates/intel`: hash length, loopback and
 * unspecified addresses, domain syntax and label count) so a feed that would be rejected there is
 * rejected here with a reason, and it adds the one check the device cannot make: a listed domain
 * must not be a public suffix. A listed domain covers every subdomain, so `co.uk` would flag a
 * whole country. The suffix list is a dependency this module does not carry: the caller passes
 * `isPublicSuffix`, and without one every domain is refused rather than published unchecked.
 *
 * Pure: no I/O, no clock. Addresses are normalised in `address.ts`; the other sources live in their
 * own modules (`csv.ts`, `stix.ts`, `misp.ts`) and end here through {@link buildFeedFromLines}.
 * Fetching and per-tenant enablement are not built.
 */

import { createHash } from "crypto";
import { normalizeAddress } from "@/lib/ioc/address";

export { normalizeAddress, type AddressResult } from "@/lib/ioc/address";

/** The kinds the engine matches. */
export type IocKind = "sha256" | "ip" | "domain";

export type RejectReason =
  | "unknown_kind"
  | "bad_hash"
  | "bad_address"
  | "unusable_address"
  | "bad_domain"
  | "non_ascii_domain"
  | "domain_too_broad"
  | "domain_too_deep"
  | "public_suffix"
  | "public_suffix_unchecked"
  | "bad_csv"
  | "bad_stix"
  | "unsupported_pattern"
  | "revoked"
  | "expired"
  | "not_yet_valid"
  | "bad_misp"
  | "not_for_detection"
  | "deleted";

export interface Rejection {
  /** 1-based line number in the source text. */
  line: number;
  reason: RejectReason;
  /** The offending value, cut to 80 characters. */
  value: string;
}

export interface FeedInput {
  /** Feed name: becomes the file stem, so it is restricted (see {@link isValidFeedName}). */
  feed: string;
  text: string;
  /**
   * Whether `name` (normalised, lowercase) is itself a public suffix such as `co.uk` or
   * `blogspot.com`. Absent: every domain is refused (fail closed).
   */
  isPublicSuffix?: (name: string) => boolean;
  /** Kind assumed for a line without a `kind:` prefix (a plain list of hashes, say). */
  defaultKind?: IocKind;
  /** How many rejections to list; the total is always counted. Default 100. */
  maxRejectedListed?: number;
}

export interface FeedResult {
  feed: string;
  /** The `ioc/<feed>.txt` content: sorted, no duplicates, `\n`-terminated, empty if nothing passed. */
  text: string;
  /** SHA-256 of `text` as hex: the content-manifest key. */
  sha256: string;
  counts: { sha256: number; ip: number; domain: number; total: number };
  /** Lines carrying an indicator (blank lines and comments excluded). */
  read: number;
  /** Accepted lines that repeated an earlier indicator. */
  duplicates: number;
  rejected: Rejection[];
  rejectedTotal: number;
}

/** The engine's domain bounds (`MIN_INDICATOR_LABELS`, `MAX_INDICATOR_LABELS`, ...). */
const MIN_LABELS = 2;
const MAX_LABELS = 8;
const MAX_DOMAIN_BYTES = 253;
const MAX_LABEL_BYTES = 63;
/** Refuse a source larger than this before parsing it (the agent reads at most 512 MiB). */
export const MAX_FEED_TEXT_BYTES = 64 * 1024 * 1024;
/** Rejections a result lists when the caller does not say. */
const DEFAULT_REJECTED_LISTED = 100;
/** A listed rejection's value is cut to this many characters. */
const MAX_REJECTED_VALUE_LENGTH = 80;

const FEED_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const DOMAIN_LABEL = /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?$/;
const SHA256_HEX = /^[0-9a-fA-F]{64}$/;
const KINDS: readonly string[] = ["sha256", "ip", "domain"] satisfies IocKind[];

/**
 * A feed name the agent can use as a file stem and print in a finding: lowercase letters, digits,
 * `.`, `_`, `-`, 1 to 64 characters, starting with a letter or digit, no `..`, no trailing dot.
 */
export function isValidFeedName(name: string): boolean {
  return FEED_NAME.test(name) && !name.includes("..") && !name.endsWith(".");
}

/**
 * The checks every source makes before it parses anything.
 *
 * @throws RangeError for an invalid feed name or a source over {@link MAX_FEED_TEXT_BYTES}.
 */
export function assertFeedSource(feed: string, source: string): void {
  if (!isValidFeedName(feed)) throw new RangeError(`invalid feed name: ${JSON.stringify(feed)}`);
  if (Buffer.byteLength(source) > MAX_FEED_TEXT_BYTES) throw new RangeError("feed text too large");
}

export type DomainResult =
  | { ok: true; name: string }
  | { ok: false; reason: RejectReason };

/**
 * Normalises a DNS name as the device compares it and applies the indicator bounds: ASCII
 * lowercase, one trailing dot dropped, letters/digits/`-`/`_`, labels of 1 to 63 bytes that
 * neither start nor end with `-`, a last label that is not all digits, 2 to 8 labels. A
 * non-ASCII name is refused (convert to punycode first).
 */
export function normalizeDomain(raw: string): DomainResult {
  const stripped = raw.endsWith(".") ? raw.slice(0, -1) : raw;
  // Judge the original text: `toLowerCase` maps U+212A (KELVIN SIGN) to ASCII `k`, which would turn
  // a name the device refuses into a different indicator.
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\x7f]/.test(stripped)) return { ok: false, reason: "non_ascii_domain" };
  const name = stripped.toLowerCase();
  const reason = domainBoundsViolation(name);
  return reason === null ? { ok: true, name } : { ok: false, reason };
}

/** Why a lowercase ASCII name breaks the device's domain bounds, or null when it keeps them. */
function domainBoundsViolation(name: string): RejectReason | null {
  if (name.length === 0 || name.length > MAX_DOMAIN_BYTES) return "bad_domain";
  const labels = name.split(".");
  if (!labels.every(isValidLabel)) return "bad_domain";
  if (/^[0-9]+$/.test(labels[labels.length - 1])) return "bad_domain";
  if (labels.length < MIN_LABELS) return "domain_too_broad";
  if (labels.length > MAX_LABELS) return "domain_too_deep";
  return null;
}

function isValidLabel(label: string): boolean {
  return label.length > 0 && label.length <= MAX_LABEL_BYTES && DOMAIN_LABEL.test(label);
}

type PublicSuffixCheck = ((name: string) => boolean) | undefined;

type ParsedLine = { ok: true; kind: IocKind; value: string } | ({ ok: false } & Refusal);

function isIocKind(text: string): text is IocKind {
  return KINDS.includes(text);
}

/** A trimmed, non-comment line: its `kind:` prefix, or the default kind, then its value. */
function parseLine(line: string, defaultKind: IocKind | undefined, isPublicSuffix: PublicSuffixCheck): ParsedLine {
  const colon = line.indexOf(":");
  const prefix = colon === -1 ? "" : line.slice(0, colon);
  if (isIocKind(prefix)) return parseValue(prefix, line.slice(colon + 1).trim(), isPublicSuffix);
  if (defaultKind === undefined) return { ok: false, reason: "unknown_kind", value: line };
  return parseValue(defaultKind, line, isPublicSuffix);
}

function parseValue(kind: IocKind, value: string, isPublicSuffix: PublicSuffixCheck): ParsedLine {
  switch (kind) {
    case "sha256":
      return SHA256_HEX.test(value) ? { ok: true, kind, value: value.toLowerCase() } : { ok: false, reason: "bad_hash", value };
    case "ip": {
      const result = normalizeAddress(value);
      return result.ok ? { ok: true, kind, value: result.address } : { ok: false, reason: result.reason, value };
    }
    case "domain":
      return parseDomainValue(value, isPublicSuffix);
  }
}

function parseDomainValue(value: string, isPublicSuffix: PublicSuffixCheck): ParsedLine {
  const result = normalizeDomain(value);
  if (!result.ok) return { ok: false, reason: result.reason, value };
  if (isPublicSuffix === undefined) return { ok: false, reason: "public_suffix_unchecked", value };
  if (isPublicSuffix(result.name)) return { ok: false, reason: "public_suffix", value };
  return { ok: true, kind: "domain", value: result.name };
}

/** A rejection and the value it is about. */
export interface Refusal {
  reason: RejectReason;
  value: string;
}

/**
 * One item of a source and the 1-based line it starts on: its text (`kind:value`, or a bare value),
 * or a rejection the caller already decided on (a CSV row the CSV layer could not read).
 */
export type SourceLine = { line: number; text: string } | { line: number; refuse: Refusal };

/** The {@link SourceLine} of an item its source refused. */
export function refusedLine(line: number, reason: RejectReason, value: string): SourceLine {
  return { line, refuse: { reason, value } };
}

/**
 * Builds one feed file. A bad line is counted and listed, never fatal: one malformed line does not
 * discard a feed (the device behaves the same way).
 *
 * @throws RangeError for an invalid feed name or a source over {@link MAX_FEED_TEXT_BYTES}.
 */
export function buildFeed(input: FeedInput): FeedResult {
  assertFeedSource(input.feed, input.text);
  const lines = input.text.split(/\r?\n/).map((text, index) => ({ line: index + 1, text }));
  return buildFeedFromLines(input, lines);
}

/**
 * The core of {@link buildFeed} over lines the caller already cut, each with the number it carries
 * in the source (a CSV record can span several physical lines, so the number is not the index).
 * `input.text` is not read; the caller has checked the feed name and the source size.
 */
export function buildFeedFromLines(input: Omit<FeedInput, "text">, sourceLines: SourceLine[]): FeedResult {
  const tally = new FeedTally(input.maxRejectedListed ?? DEFAULT_REJECTED_LISTED);
  for (const item of sourceLines) {
    if ("refuse" in item) tally.reject(item.line, item.refuse);
    else tally.readText(item.line, item.text, input.defaultKind, input.isPublicSuffix);
  }
  return tally.result(input.feed);
}

/** What one feed build has read: the indicators it accepted, each once, and what it rejected. */
class FeedTally {
  private readonly seen = new Set<string>();
  private readonly accepted: { kind: IocKind; value: string }[] = [];
  private readonly rejected: Rejection[] = [];
  private rejectedTotal = 0;
  private read = 0;
  private duplicates = 0;

  constructor(private readonly maxListed: number) {}

  /** One line of text. A blank line or a comment carries no indicator and is not counted as read. */
  readText(line: number, text: string, defaultKind: IocKind | undefined, isPublicSuffix: PublicSuffixCheck): void {
    const trimmed = text.trim();
    if (trimmed === "" || trimmed.startsWith("#")) return;
    const parsed = parseLine(trimmed, defaultKind, isPublicSuffix);
    if (parsed.ok) this.accept(parsed.kind, parsed.value);
    else this.reject(line, parsed);
  }

  /** Counts a rejection, and lists it while the list has room. */
  reject(line: number, refusal: Refusal): void {
    this.read++;
    this.rejectedTotal++;
    if (this.rejected.length < this.maxListed) {
      this.rejected.push({ line, reason: refusal.reason, value: refusal.value.slice(0, MAX_REJECTED_VALUE_LENGTH) });
    }
  }

  private accept(kind: IocKind, value: string): void {
    this.read++;
    const key = `${kind}:${value}`;
    if (this.seen.has(key)) {
      this.duplicates++;
      return;
    }
    this.seen.add(key);
    this.accepted.push({ kind, value });
  }

  result(feed: string): FeedResult {
    const lines = this.accepted.map((a) => `${a.kind}:${a.value}`).sort();
    const text = lines.length === 0 ? "" : `${lines.join("\n")}\n`;
    const count = (kind: IocKind) => this.accepted.filter((a) => a.kind === kind).length;
    return {
      feed,
      text,
      sha256: createHash("sha256").update(text).digest("hex"),
      counts: { sha256: count("sha256"), ip: count("ip"), domain: count("domain"), total: this.accepted.length },
      read: this.read,
      duplicates: this.duplicates,
      rejected: this.rejected,
      rejectedTotal: this.rejectedTotal,
    };
  }
}

/**
 * Content of the `ioc/VERSION` file the agent reads: one line, trimmed and bounded by the agent
 * (printable, at most 64 characters).
 *
 * @throws RangeError when `version` is empty, longer than 64 characters or not printable ASCII.
 */
export function versionFile(version: string): string {
  if (!/^[\x21-\x7e]{1,64}$/.test(version)) throw new RangeError(`invalid feed version: ${JSON.stringify(version)}`);
  return `${version}\n`;
}
