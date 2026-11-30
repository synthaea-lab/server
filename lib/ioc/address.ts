/**
 * IP addresses as the IOC feed builder publishes them (issue #60): the canonical text the device
 * compares, and the refusals the device makes at load (`crates/intel`).
 *
 * Pure: no I/O, no clock.
 */

import { isIP } from "net";
import type { RejectReason } from "@/lib/ioc/feed";

export type AddressResult = { ok: true; address: string } | { ok: false; reason: RejectReason };

const BAD_ADDRESS: AddressResult = { ok: false, reason: "bad_address" };
const UNUSABLE_ADDRESS: AddressResult = { ok: false, reason: "unusable_address" };

/**
 * Canonical text of an address, or a reason. An IPv4-mapped IPv6 address becomes its IPv4 form (the
 * device canonicalises the same way), and loopback and unspecified addresses are refused.
 */
export function normalizeAddress(raw: string): AddressResult {
  const text = raw.trim();
  const version = isIP(text);
  if (version === 0) return BAD_ADDRESS;
  // `isIP` accepts a zone (`fe80::1%eth0`), which the device's parser has no place for: dropping it
  // would widen a scoped indicator to every interface.
  if (text.includes("%")) return BAD_ADDRESS;
  // `isIP` accepts only dotted-quad decimal, so the parts are 0..255.
  return version === 4 ? v4Address(text.split(".").map(Number)) : v6Address(text);
}

function v4Address(octets: number[]): AddressResult {
  if (octets[0] === 127 || octets.every((octet) => octet === 0)) return UNUSABLE_ADDRESS;
  return { ok: true, address: octets.join(".") };
}

function v6Address(text: string): AddressResult {
  const groups = expandV6(text);
  if (groups === null) return BAD_ADDRESS;
  if (isV4Mapped(groups)) return v4Address([groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff]);
  if (isLoopbackOrUnspecifiedV6(groups)) return UNUSABLE_ADDRESS;
  return { ok: true, address: compressV6(groups) };
}

function isV4Mapped(groups: number[]): boolean {
  return groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
}

function isLoopbackOrUnspecifiedV6(groups: number[]): boolean {
  const loopback = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
  const unspecified = groups.every((g) => g === 0);
  return loopback || unspecified;
}

/** The 8 groups of a valid IPv6 text (`isIP` already said it is one), or `null`. */
function expandV6(text: string): number[] | null {
  const texts = groupTexts(withV4TailAsGroups(text));
  if (texts === null) return null;
  const groups = texts.map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

/** `text` with a trailing dotted IPv4 (`::ffff:1.2.3.4`) rewritten as the two hex groups it stands for. */
function withV4TailAsGroups(text: string): string {
  const tail = text.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!tail) return text;
  const v = tail.slice(1).map(Number);
  return text.slice(0, tail.index) + ((v[0] << 8) | v[1]).toString(16) + ":" + ((v[2] << 8) | v[3]).toString(16);
}

/** The 8 group texts of `body` with its `::` filled with zeros, or `null` when they cannot be 8. */
function groupTexts(body: string): string[] | null {
  const halves = body.split("::");
  if (halves.length > 2) return null;
  const head = colonSeparated(halves[0]);
  if (halves.length === 1) return head.length === 8 ? head : null;
  const rest = colonSeparated(halves[1]);
  const fill = 8 - head.length - rest.length;
  return fill < 0 ? null : [...head, ...Array<string>(fill).fill("0"), ...rest];
}

function colonSeparated(text: string): string[] {
  return text === "" ? [] : text.split(":");
}

/** RFC 5952 text: lowercase, the longest run of two or more zero groups as `::`. */
function compressV6(groups: number[]): string {
  const run = longestZeroRun(groups);
  const hex = (slice: number[]) => slice.map((g) => g.toString(16)).join(":");
  if (run.length < 2) return hex(groups);
  return `${hex(groups.slice(0, run.at))}::${hex(groups.slice(run.at + run.length))}`;
}

/** The first of the longest runs of zero groups; `length` is 0 when there is none. */
function longestZeroRun(groups: number[]): { at: number; length: number } {
  let best = { at: -1, length: 0 };
  for (let i = 0; i < groups.length; ) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < groups.length && groups[j] === 0) j++;
    if (j - i > best.length) best = { at: i, length: j - i };
    i = j;
  }
  return best;
}
