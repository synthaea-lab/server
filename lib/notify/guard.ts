import { Resolver } from "node:dns/promises";
import type { Env } from "./secret";
import { isIP } from "node:net";

/**
 * The SSRF guard of the notification channel (#863).
 *
 * A channel URL is chosen by a tenant admin and called by the server, so it must not be
 * a way into the server's own network. The caller resolves the name once with
 * `resolvePublicTarget`, and the HTTP client connects to the returned address (keeping the
 * original `Host` and SNI): a DNS answer that changes between check and connect cannot pass.
 */

export type BlockReason = "scheme" | "port" | "credentials" | "address" | "dns";

export class NotifyBlockedError extends Error {
  constructor(public readonly reason: BlockReason) {
    super(`notification target refused: ${reason}`);
    this.name = "NotifyBlockedError";
  }
}

export interface PublicTarget {
  url: URL;
  /** Every validated address, in the order the resolver gave them: the client tries them in turn. */
  addresses: { address: string; family: 4 | 6 }[];
}

/** Parses a dotted IPv4 string (already normalised by `URL`) into 4 bytes, or null. */
function parseV4(text: string): number[] | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const bytes = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return bytes.every((b) => b >= 0 && b <= 255) ? bytes : null;
}

/** Parses colon-separated hex groups (one side of a `::`); the empty side has no group. */
function parseV6Groups(text: string): number[] | null {
  if (text === "") return [];
  const groups: number[] = [];
  for (const group of text.split(":")) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    groups.push(parseInt(group, 16));
  }
  return groups;
}

/** Expands the text (zone and IPv4 tail already removed) to its 8 groups, `::` filled with zeros. */
function expandV6Groups(text: string): number[] | null {
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = parseV6Groups(halves[0]);
  const rest = halves.length === 2 ? parseV6Groups(halves[1]) : [];
  if (!head || !rest) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const fill = 8 - head.length - rest.length;
  if (fill < 1) return null;
  return [...head, ...new Array<number>(fill).fill(0), ...rest];
}

/**
 * Splits off an embedded dotted IPv4 tail, standing two zero groups in for it so the rest parses
 * as plain hex groups. `tail` is null when the address has none, and undefined when it is invalid.
 */
function splitV4Tail(text: string): { groupsText: string; tail: number[] | null } | undefined {
  const lastColon = text.lastIndexOf(":");
  const last = text.slice(lastColon + 1);
  if (!last.includes(".")) return { groupsText: text, tail: null };
  const tail = parseV4(last);
  if (!tail) return undefined;
  return { groupsText: text.slice(0, lastColon + 1) + "0:0", tail };
}

/** Parses an IPv6 string (with `::` and an optional embedded IPv4 tail) into 16 bytes. */
function parseV6(text: string): number[] | null {
  const withoutZone = text.toLowerCase().split("%")[0];
  const split = splitV4Tail(withoutZone);
  if (!split) return null;
  const groups = expandV6Groups(split.groupsText);
  if (!groups) return null;
  const bytes = groups.flatMap((g) => [g >> 8, g & 0xff]);
  if (split.tail) bytes.splice(12, 4, ...split.tail);
  return bytes;
}

/**
 * The ranges a tenant-chosen URL may not reach, taken from the IANA special-purpose address
 * registries (IPv4: iana.org/assignments/iana-ipv4-special-registry, IPv6:
 * iana.org/assignments/iana-ipv6-special-registry; read 2026-10-19) and not only from the notification
 * design's list, which is a minimum. Every entry that is not globally reachable is here, and so are the
 * few that are (the AS112 and AMT anycast prefixes, the PCP and TURN anycast addresses): no
 * webhook receiver lives there, so refusing them costs nothing and keeps the table simple. An
 * address that embeds an IPv4 (mapped, translated, NAT64, 6to4, IPv4-compatible) is judged by
 * the IPv4 it embeds; the 2001::/23 block (IETF protocol assignments, Teredo included) is
 * refused as a whole.
 */
export const SPECIAL_V4_CIDRS = [
  "0.0.0.0/8", // "this network", 0.0.0.0/32 included
  "10.0.0.0/8", // private
  "100.64.0.0/10", // shared address space (CGNAT)
  "127.0.0.0/8", // loopback
  "169.254.0.0/16", // link-local, the cloud metadata address
  "172.16.0.0/12", // private
  "192.0.0.0/24", // IETF protocol assignments
  "192.0.2.0/24", // documentation (TEST-NET-1)
  "192.31.196.0/24", // AS112-v4
  "192.52.193.0/24", // AMT
  "192.88.99.0/24", // 6to4 relay anycast (deprecated)
  "192.168.0.0/16", // private
  "192.175.48.0/24", // direct delegation AS112
  "198.18.0.0/15", // benchmarking
  "198.51.100.0/24", // documentation (TEST-NET-2)
  "203.0.113.0/24", // documentation (TEST-NET-3)
  "224.0.0.0/4", // multicast
  "240.0.0.0/4", // reserved, 255.255.255.255/32 (limited broadcast) included
] as const;

export const SPECIAL_V6_CIDRS = [
  "::/128", // unspecified
  "::1/128", // loopback
  "100::/64", // discard-only
  "100:0:0:1::/64", // dummy IPv6 prefix
  "2001::/23", // IETF protocol assignments: Teredo 2001::/32, benchmarking, AMT, AS112, ORCHID, drone ID
  "2001:db8::/32", // documentation
  "3fff::/20", // documentation (RFC 9637)
  "5f00::/16", // SRv6 SIDs
  "64:ff9b:1::/48", // NAT64 local-use
  "fc00::/7", // unique local (the IPv6 metadata address included)
  "fe80::/10", // link-local
  "fec0::/10", // site-local (deprecated)
  "ff00::/8", // multicast
] as const;

function parseV4Strict(text: string): number[] {
  const bytes = parseV4(text);
  if (!bytes) throw new Error(`invalid IPv4 constant: ${text}`);
  return bytes;
}

function parseV6Strict(text: string): number[] {
  const bytes = parseV6(text);
  if (!bytes) throw new Error(`invalid IPv6 constant: ${text}`);
  return bytes;
}

function v4AsNumber(b: number[]): number {
  return ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
}

function parseCidr4(cidr: string): { base: number; mask: number } {
  const [addr, len] = cidr.split("/");
  const base = v4AsNumber(parseV4Strict(addr));
  const bits = Number(len);
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { base: (base & mask) >>> 0, mask };
}

function parseCidr6(cidr: string): { bytes: number[]; bits: number } {
  const [addr, len] = cidr.split("/");
  return { bytes: parseV6Strict(addr), bits: Number(len) };
}

const V4_TABLE = SPECIAL_V4_CIDRS.map(parseCidr4);
const V6_TABLE = SPECIAL_V6_CIDRS.map(parseCidr6);

function inV6(b: number[], c: { bytes: number[]; bits: number }): boolean {
  let left = c.bits;
  for (let i = 0; left > 0; i++, left -= 8) {
    const mask = left >= 8 ? 0xff : (0xff << (8 - left)) & 0xff;
    if ((b[i] & mask) !== (c.bytes[i] & mask)) return false;
  }
  return true;
}

function isPrivateV4(b: number[]): boolean {
  const n = v4AsNumber(b);
  return V4_TABLE.some((c) => ((n & c.mask) >>> 0) === c.base);
}

/** The ways an IPv6 address carries an IPv4 one. The forms are disjoint, so their order does not matter. */
type V4Embedding = "compatible" | "mapped" | "translated" | "nat64" | "6to4";

function isAllZero(b: number[], from: number, to: number): boolean {
  return b.slice(from, to).every((x) => x === 0);
}

const V4_EMBEDDINGS: { form: V4Embedding; matches: (b: number[]) => boolean }[] = [
  // ::a.b.c.d (IPv4-compatible, deprecated); `::` and `::1` have this shape too.
  { form: "compatible", matches: (b) => isAllZero(b, 0, 12) },
  // ::ffff:a.b.c.d (IPv4-mapped).
  { form: "mapped", matches: (b) => isAllZero(b, 0, 10) && b[10] === 0xff && b[11] === 0xff },
  // ::ffff:0:a.b.c.d (IPv4-translated, deprecated).
  {
    form: "translated",
    matches: (b) => isAllZero(b, 0, 8) && b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0,
  },
  // 64:ff9b::/96 (NAT64). (64:ff9b:1::/48 is in the table, refused whole.)
  { form: "nat64", matches: (b) => b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && isAllZero(b, 4, 12) },
  // 2002::/16 (6to4).
  { form: "6to4", matches: (b) => b[0] === 0x20 && b[1] === 0x02 },
];

function v4EmbeddingOf(b: number[]): V4Embedding | null {
  return V4_EMBEDDINGS.find((e) => e.matches(b))?.form ?? null;
}

/** The IPv4 the form carries: 6to4 holds it in bytes 2..5, every other form in the last four. */
function embeddedV4(b: number[], form: V4Embedding): number[] {
  return form === "6to4" ? b.slice(2, 6) : b.slice(12, 16);
}

/** `::` to `::ff`: the compatible shape of the unspecified and loopback addresses and their neighbours. */
function hasZeroCompatiblePrefix(b: number[]): boolean {
  return b[12] === 0 && b[13] === 0 && b[14] === 0;
}

function isPrivateV6(b: number[]): boolean {
  const form = v4EmbeddingOf(b);
  // `::`, `::1` and their neighbours are refused outright; every other embedding is judged by the IPv4 it carries.
  if (form === "compatible" && hasZeroCompatiblePrefix(b)) return true;
  if (form) return isPrivateV4(embeddedV4(b, form));
  return V6_TABLE.some((c) => inV6(b, c));
}

/** Parses the address by its family and judges it; an unparseable or non-IP address is judged refused. */
function judgeByFamily(
  address: string,
  judgeV4: (bytes: number[]) => boolean,
  judgeV6: (bytes: number[]) => boolean
): boolean {
  const family = isIP(address);
  const bytes = family === 4 ? parseV4(address) : family === 6 ? parseV6(address) : null;
  if (!bytes) return true;
  return family === 4 ? judgeV4(bytes) : judgeV6(bytes);
}

/** True when the address is not one a tenant-chosen URL may reach. Unparseable means true. */
export function isPrivateAddress(address: string): boolean {
  if (isMetadataAddress(address)) return true;
  return judgeByFamily(address, isPrivateV4, isPrivateV6);
}

/**
 * Cloud metadata services that sit outside the ranges above or inside a range an allowlist may
 * open: AWS IPv6 (`fd00:ec2::254`, in fc00::/7), Alibaba (`100.100.100.200`, in CGNAT), Oracle
 * (`192.0.0.192`) and Azure's WireServer (`168.63.129.16`, a public address). They are refused
 * for everyone, allowlisted or not; 169.254.169.254 and the ECS task endpoint are link-local.
 */
export const METADATA_ADDRESSES = ["fd00:ec2::254", "100.100.100.200", "192.0.0.192", "168.63.129.16"] as const;

/** The address's bytes as text, so that two spellings of one address compare equal; empty if unparseable. */
function addressKey(address: string): string {
  return (isIP(address) === 6 ? (parseV6(address) ?? []) : (parseV4(address) ?? [])).join(".");
}

const METADATA_KEYS = METADATA_ADDRESSES.map(addressKey);
const METADATA_V4_KEYS = METADATA_ADDRESSES.filter((m) => isIP(m) === 4).map(addressKey);

/**
 * Every IPv6 form that carries an IPv4 address: the metadata and never-allowed checks look
 * through all of them. Two sets once each missed one, the metadata check the compatible form
 * (`::168.63.129.16` passed) and the never-allowed check the translated one
 * (`::ffff:0:127.0.0.1` passed for an allowlisted host).
 */
const EVERY_EMBEDDING: ReadonlySet<V4Embedding> = new Set<V4Embedding>(V4_EMBEDDINGS.map((e) => e.form));

function isMetadataAddress(address: string): boolean {
  const target = addressKey(address);
  if (!target) return false;
  if (METADATA_KEYS.includes(target)) return true;
  if (isIP(address) !== 6) return false;
  // The same addresses reached through any form that carries an IPv4.
  const bytes = parseV6(address);
  const form = bytes ? v4EmbeddingOf(bytes) : null;
  if (!bytes || !form || !EVERY_EMBEDDING.has(form)) return false;
  return METADATA_V4_KEYS.includes(embeddedV4(bytes, form).join("."));
}

function isNeverAllowedV4(b: number[]): boolean {
  return b[0] === 0 || b[0] === 127 || (b[0] === 169 && b[1] === 254);
}

function isNeverAllowedV6(b: number[]): boolean {
  const form = v4EmbeddingOf(b);
  // Of `::` to `::ff`, only the unspecified and the loopback address are never allowed.
  if (form === "compatible" && hasZeroCompatiblePrefix(b)) return b[15] <= 1;
  if (form && EVERY_EMBEDDING.has(form)) return isNeverAllowedV4(embeddedV4(b, form));
  return b[0] === 0xfe && (b[1] & 0xc0) === 0x80; // fe80::/10
}

/**
 * Addresses no allowlist can open: loopback, link-local (the cloud metadata address included) and
 * the unspecified address, judged by the embedded IPv4 for every form that carries one. The operator allowlist (`NOTIFY_ALLOWED_PRIVATE_HOSTS`) is for an on-prem receiver
 * on a private network, not for the server's own host or its metadata service.
 */
export function isNeverAllowed(address: string): boolean {
  if (isMetadataAddress(address)) return true;
  return judgeByFamily(address, isNeverAllowedV4, isNeverAllowedV6);
}

export interface GuardOptions {
  /**
   * Tests only: lets an allowlisted host resolve to loopback, which production never allows.
   * Not read from the environment.
   */
  unsafeAllowLoopbackForTests?: boolean;
  /** Ports allowed besides 443 (the server's explicit allowlist). */
  extraPorts?: ReadonlySet<number>;
  /**
   * `<tenant id>:<host>` entries a server operator allowed to resolve to private addresses
   * (NOTIFY_ALLOWED_PRIVATE_HOSTS): a tenant cannot aim a channel at another
   * tenant's on-prem host, and there is no wildcard tenant.
   */
  allowedPrivateHosts?: ReadonlySet<string>;
  /** The tenant the channel belongs to; without it no private host is allowed. */
  tenantId?: string;
  /** Injected for tests; defaults to the system resolver. */
  resolve?: (host: string) => Promise<string[]>;
}

/**
 * The default resolver. It is c-ares (`dns.Resolver`) with its own timeout and retry count, not
 * `dns.lookup`: `getaddrinfo` cannot be cancelled and holds one of libuv's four threads until it
 * answers, so eight tenants with black-holed names could stall every other lookup in the process
 * past the send's 10 s deadline. The cost: c-ares reads `resolv.conf` but not `/etc/hosts`, so an
 * allowlisted on-prem name has to be in DNS (or be an IP literal, which needs no lookup).
 */
async function systemResolve(host: string): Promise<string[]> {
  const resolver = new Resolver({ timeout: 1500, tries: 2 });
  const [v4, v6] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
  const found = [...(v4.status === "fulfilled" ? v4.value : []), ...(v6.status === "fulfilled" ? v6.value : [])];
  if (found.length === 0) throw v4.status === "rejected" ? v4.reason : new Error("no address");
  return found;
}

/**
 * Parses `NOTIFY_ALLOWED_PRIVATE_HOSTS` (comma-separated `<tenant id>:<host>`; an entry with no
 * tenant, or a `*` tenant, is ignored) and `NOTIFY_ALLOWED_PORTS` (comma-separated).
 */
export function guardOptionsFromEnv(env: Env = process.env): GuardOptions {
  const list = (v: string | undefined) =>
    (v ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return {
    allowedPrivateHosts: new Set(
      list(env.NOTIFY_ALLOWED_PRIVATE_HOSTS).filter((e) => {
        const i = e.indexOf(":");
        return i > 0 && e.slice(0, i) !== "*" && i < e.length - 1;
      })
    ),
    extraPorts: new Set(list(env.NOTIFY_ALLOWED_PORTS).map(Number).filter((n) => n > 0 && n < 65536)),
  };
}

/** The URL, if it is https on 443 or an allowed port, with no credentials. */
function parseAllowedUrl(raw: string, extraPorts: ReadonlySet<number> | undefined): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new NotifyBlockedError("scheme");
  }
  if (url.protocol !== "https:") throw new NotifyBlockedError("scheme");
  if (url.username || url.password) throw new NotifyBlockedError("credentials");
  const port = url.port === "" ? 443 : Number(url.port);
  if (port !== 443 && !extraPorts?.has(port)) throw new NotifyBlockedError("port");
  return url;
}

/** The host as the allowlist and the resolver see it: no brackets, no trailing dot, lower case. */
function normalizedHost(url: URL): string {
  // `URL` has already folded decimal, octal and hex IPv4 forms to dotted decimal.
  return url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
}

function isAllowlistedPrivateHost(host: string, opts: GuardOptions): boolean {
  if (!opts.tenantId) return false;
  return opts.allowedPrivateHosts?.has(`${opts.tenantId.toLowerCase()}:${host}`) ?? false;
}

/** An IP literal is its own answer; a name is resolved once, and no answer is a `dns` refusal. */
async function resolveAddresses(host: string, resolve: GuardOptions["resolve"]): Promise<string[]> {
  if (isIP(host)) return [host];
  let addresses: string[];
  try {
    addresses = await (resolve ?? systemResolve)(host);
  } catch {
    throw new NotifyBlockedError("dns");
  }
  if (addresses.length === 0) throw new NotifyBlockedError("dns");
  return addresses;
}

function assertAddressesAllowed(addresses: string[], allowPrivate: boolean, opts: GuardOptions): void {
  if (!allowPrivate && addresses.some(isPrivateAddress)) throw new NotifyBlockedError("address");
  // An allowlisted private host is still never the server's own loopback, link-local or metadata address.
  if (allowPrivate && !opts.unsafeAllowLoopbackForTests && addresses.some(isNeverAllowed)) {
    throw new NotifyBlockedError("address");
  }
}

/**
 * Checks the URL syntactically, resolves its host once and checks every answer.
 * Throws `NotifyBlockedError`; the reason is for the server log, not for the tenant.
 */
export async function resolvePublicTarget(raw: string, opts: GuardOptions = {}): Promise<PublicTarget> {
  const url = parseAllowedUrl(raw, opts.extraPorts);
  const host = normalizedHost(url);
  const allowPrivate = isAllowlistedPrivateHost(host, opts);
  const addresses = await resolveAddresses(host, opts.resolve);
  assertAddressesAllowed(addresses, allowPrivate, opts);
  return { url, addresses: addresses.map((address) => ({ address, family: isIP(address) === 6 ? 6 : 4 })) };
}
