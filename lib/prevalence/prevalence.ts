import { and, count, countDistinct, desc, eq, gte, inArray, lt, max, min, or, sql, sum, type SQL } from "drizzle-orm";
import type { Executor } from "@/lib/db";
import { prevalenceSightings } from "@/lib/db/schema";
import { excluded } from "@/lib/db/upsert";

/**
 * Fleet prevalence (issue #76, Layer 5): how many hosts of a tenant have
 * shown a hash, image path, parent->child transition or domain, and since
 * when. Counters are per tenant and per agent; cross-tenant statistics are
 * deliberately not derivable from this table.
 */
export const PREVALENCE_KINDS = ["sha256", "image_path", "transition", "domain"] as const;
export type PrevalenceKind = (typeof PREVALENCE_KINDS)[number];

/** Whether a string (a query parameter, a stored `kind` column) is one of the prevalence kinds. */
export function isPrevalenceKind(value: string): value is PrevalenceKind {
  return (PREVALENCE_KINDS as readonly string[]).includes(value);
}

export type Observation = { kind: PrevalenceKind; key: string };

export type Prevalence = {
  hostCount: number;
  eventCount: number;
  firstSeen: Date;
  lastSeen: Date;
};

/** Bounds a single key so an attacker-chosen path or domain cannot bloat the table. */
const MAX_KEY_LENGTH = 1024;

const SHA256 = /^[0-9a-f]{64}$/;
const WINDOWS_PATH = /^([a-z]:\\|\\\\)/i;

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Windows paths compare case-insensitively, so `C:\Windows\X.exe` and
 * `c:\windows\x.exe` must be one key or a single binary reads as rare.
 * POSIX paths are case-sensitive and stay as reported.
 */
export function normalizeImagePath(path: string): string {
  return WINDOWS_PATH.test(path) ? path.toLowerCase() : path;
}

/** Trailing-dot and case-insensitive: `Example.COM.` and `example.com` are one domain. */
export function normalizeDomain(domain: string): string {
  return domain.toLowerCase().replace(/\.$/, "");
}

/**
 * What one serialized `schema::Event` says about prevalence. Pure, and
 * tolerant: an event of an unknown shape yields nothing rather than an error,
 * because this runs on attacker-influenced JSON after the detection is stored.
 */
export function extractObservations(event: unknown): Observation[] {
  if (typeof event !== "object" || event === null) return [];
  const e = event as Record<string, unknown>;
  const found = e.type === "exec" ? execObservations(e) : e.type === "dns_query" ? dnsObservations(e) : [];
  return found.filter((o) => o.key.length > 0 && o.key.length <= MAX_KEY_LENGTH);
}

function execObservations(exec: Record<string, unknown>): Observation[] {
  const found: Observation[] = [];
  const sha = nonEmptyString(exec.sha256)?.toLowerCase();
  if (sha && SHA256.test(sha)) found.push({ kind: "sha256", key: sha });
  const image = nonEmptyString(exec.image_path);
  if (!image) return found;
  const normalizedImage = normalizeImagePath(image);
  found.push({ kind: "image_path", key: normalizedImage });
  // The parent's full path when the platform resolved one, else its comm.
  const parent = nonEmptyString(exec.parent_image_path) ?? nonEmptyString(exec.parent_comm);
  if (parent) found.push({ kind: "transition", key: `${normalizeImagePath(parent)} -> ${normalizedImage}` });
  return found;
}

function dnsObservations(dnsQuery: Record<string, unknown>): Observation[] {
  const query = nonEmptyString(dnsQuery.query);
  return query ? [{ kind: "domain", key: normalizeDomain(query) }] : [];
}

/** One `(kind, key)` folded over however many events showed it. */
export type Sighting = Observation & { firstSeen: Date; lastSeen: Date; count: number };

/**
 * Folds events into one sighting per `(kind, key)`: a batch of a hundred
 * `curl` execs becomes one row to write, not a hundred. Also what makes a
 * single multi-row upsert legal, since Postgres refuses to touch the same
 * conflict target twice in one statement.
 */
export function aggregateSightings(
  items: { at: Date; observations: Observation[] }[]
): Sighting[] {
  const folded = new Map<string, Sighting>();
  for (const { at, observations } of items) {
    for (const { kind, key } of observations) {
      const id = `${kind}\u0000${key}`;
      const seen = folded.get(id);
      if (!seen) {
        folded.set(id, { kind, key, firstSeen: at, lastSeen: at, count: 1 });
      } else {
        if (at < seen.firstSeen) seen.firstSeen = at;
        if (at > seen.lastSeen) seen.lastSeen = at;
        seen.count += 1;
      }
    }
  }
  return Array.from(folded.values());
}

/** 8 bound parameters per row against Postgres's 32767 limit, with headroom. */
const ROWS_PER_STATEMENT = 1000;

/**
 * Writes sightings for `agentId`. `first_seen` only ever moves earlier and
 * `last_seen` later, so events arriving out of order (an agent flushing a
 * spool after an outage) cannot make something look newer than it is.
 * `sightings` must hold each `(kind, key)` once ([`aggregateSightings`]).
 */
export async function recordSightings(
  db: Executor,
  tenantId: string,
  agentId: string,
  sightings: Sighting[]
): Promise<void> {
  for (let i = 0; i < sightings.length; i += ROWS_PER_STATEMENT) {
    const rows = sightings
      .slice(i, i + ROWS_PER_STATEMENT)
      .map((s) => ({ tenantId, agentId, kind: s.kind, key: s.key, firstSeen: s.firstSeen, lastSeen: s.lastSeen, count: s.count }));
    await db
      .insert(prevalenceSightings)
      .values(rows)
      .onConflictDoUpdate({
        target: [prevalenceSightings.tenantId, prevalenceSightings.kind, prevalenceSightings.key, prevalenceSightings.agentId],
        set: {
          firstSeen: sql<Date>`least(${prevalenceSightings.firstSeen}, ${excluded(prevalenceSightings.firstSeen)})`,
          lastSeen: sql<Date>`greatest(${prevalenceSightings.lastSeen}, ${excluded(prevalenceSightings.lastSeen)})`,
          count: sql<number>`${prevalenceSightings.count} + ${excluded(prevalenceSightings.count)}`,
        },
      });
  }
}

/** Records that `agentId` showed each observation at `at` (one event's worth). */
export async function recordObservations(
  db: Executor,
  tenantId: string,
  agentId: string,
  at: Date,
  observations: Observation[]
): Promise<void> {
  await recordSightings(db, tenantId, agentId, aggregateSightings([{ at, observations }]));
}

/** What the fleet's sightings of one `(kind, key)` add up to: the columns of a {@link Prevalence}. */
function prevalenceAggregates() {
  return {
    hostCount: count(),
    eventCount: sum(prevalenceSightings.count).mapWith(Number),
    firstSeen: min(prevalenceSightings.firstSeen),
    lastSeen: max(prevalenceSightings.lastSeen),
  };
}

type PrevalenceAggregates = { hostCount: number; eventCount: number | null; firstSeen: Date | null; lastSeen: Date | null };

/** The aggregates as a {@link Prevalence}, or `null` when no sighting was folded into them. */
function toPrevalence({ hostCount, eventCount, firstSeen, lastSeen }: PrevalenceAggregates): Prevalence | null {
  if (hostCount === 0 || !firstSeen || !lastSeen) return null;
  return { hostCount, eventCount: eventCount ?? 0, firstSeen, lastSeen };
}

function isKey({ kind, key }: Observation): SQL | undefined {
  return and(eq(prevalenceSightings.kind, kind), eq(prevalenceSightings.key, key));
}

function isTenantSightingOf(tenantId: string, observation: Observation): SQL | undefined {
  return and(eq(prevalenceSightings.tenantId, tenantId), isKey(observation));
}

/** The fleet's prevalence of one key, or `null` if this tenant has never seen it. */
export async function getPrevalence(
  db: Executor,
  tenantId: string,
  kind: PrevalenceKind,
  key: string
): Promise<Prevalence | null> {
  const [aggregates] = await db.select(prevalenceAggregates()).from(prevalenceSightings).where(isTenantSightingOf(tenantId, { kind, key }));
  return aggregates ? toPrevalence(aggregates) : null;
}

/**
 * The sha256 keys of a tenant seen on at least `minHosts` distinct hosts: the members of the
 * common-set snapshot (`lib/content/common-set-snapshot.ts`). At most `limit` are returned,
 * most widespread first; `truncated` says there were more, which a caller building a snapshot
 * must treat as a failure, not drop: a filter missing common hashes reads them as rare.
 */
export async function getCommonHashes(
  db: Executor,
  tenantId: string,
  minHosts: number,
  limit: number
): Promise<{ hashes: string[]; truncated: boolean }> {
  const rows = await db
    .select({ key: prevalenceSightings.key })
    .from(prevalenceSightings)
    .where(and(eq(prevalenceSightings.tenantId, tenantId), eq(prevalenceSightings.kind, "sha256")))
    .groupBy(prevalenceSightings.key)
    .having(gte(count(), minHosts))
    .orderBy(desc(count()), prevalenceSightings.key)
    .limit(limit + 1);
  return { hashes: rows.slice(0, limit).map((r) => r.key), truncated: rows.length > limit };
}

/**
 * How many of a tenant's hosts have reported anything: the snapshot's `hosts_covered`, which
 * gates the "not in the common set" evidence (a fresh fleet must not look all-rare). Counts
 * agents with at least one sighting of any kind, so a host whose events carried nothing
 * countable is not counted.
 */
export async function countReportingHosts(db: Executor, tenantId: string): Promise<number> {
  const [row] = await db
    .select({ hosts: countDistinct(prevalenceSightings.agentId) })
    .from(prevalenceSightings)
    .where(eq(prevalenceSightings.tenantId, tenantId));
  return row?.hosts ?? 0;
}

/** Row cap for one `(kind, key)` pivot — a hash that somehow showed up on every
 * host of a huge fleet still returns a bounded, renderable list. */
export const MAX_PIVOT_HOSTS = 500;

/** One pivot's sightings, capped at [`MAX_PIVOT_HOSTS`]; `truncated` says when
 * there were more, same shape as `damage-manifest.ts`'s `DamageManifest`. */
export type SightingsPage = {
  sightings: { agentId: string; firstSeen: Date; lastSeen: Date; count: number }[];
  truncated: boolean;
};

/**
 * Every host (agent) that showed `(kind, key)`, for the "everywhere this ran"
 * pivot (`lib/graph.ts`'s `hashPivot`) — one row per agent, unlike
 * `getPrevalence`'s fleet-wide aggregate. `null` if the tenant never saw it,
 * same convention as `getPrevalence`. `take`s one row past the cap (rather
 * than exactly the cap) so hitting it is a fact the caller can report, not a
 * silent cut a console would read as the whole fleet.
 */
export async function getSightingsOf(
  db: Executor,
  tenantId: string,
  kind: PrevalenceKind,
  key: string
): Promise<SightingsPage | null> {
  const rows = await db
    .select({
      agentId: prevalenceSightings.agentId,
      firstSeen: prevalenceSightings.firstSeen,
      lastSeen: prevalenceSightings.lastSeen,
      count: prevalenceSightings.count,
    })
    .from(prevalenceSightings)
    .where(isTenantSightingOf(tenantId, { kind, key }))
    .orderBy(desc(prevalenceSightings.lastSeen))
    .limit(MAX_PIVOT_HOSTS + 1);
  if (rows.length === 0) return null;
  const truncated = rows.length > MAX_PIVOT_HOSTS;
  return { sightings: truncated ? rows.slice(0, MAX_PIVOT_HOSTS) : rows, truncated };
}

/** Stable map key for one `(kind, key)`. */
export function prevalenceKey(kind: PrevalenceKind, key: string): string {
  return `${kind}\u0000${key}`;
}

/** Most distinct keys looked up for one page: bounds the query a case with many detections issues. */
export const MAX_LOOKUPS = 200;

/**
 * The observations [`getPrevalenceBatch`] actually looks up: the first
 * [`MAX_LOOKUPS`] distinct ones. The cap applies to the whole case, so
 * [`triageLines`] must be told this set rather than apply a cap of its own.
 */
export function lookedUpKeys(observations: Observation[]): Observation[] {
  const wanted = new Map<string, Observation>();
  for (const o of observations) wanted.set(prevalenceKey(o.kind, o.key), o);
  return Array.from(wanted.values()).slice(0, MAX_LOOKUPS);
}

/**
 * Prevalence of many keys at once, for the console. One grouped query, not one
 * per key; keys beyond [`MAX_LOOKUPS`] are not looked up (and so are absent from
 * the result, which a caller must not read as "never seen").
 */
export async function getPrevalenceBatch(
  db: Executor,
  tenantId: string,
  observations: Observation[]
): Promise<Map<string, Prevalence>> {
  const keys = lookedUpKeys(observations);
  const found = new Map<string, Prevalence>();
  if (keys.length === 0) return found;

  const rows = await db
    .select({ kind: prevalenceSightings.kind, key: prevalenceSightings.key, ...prevalenceAggregates() })
    .from(prevalenceSightings)
    .where(and(eq(prevalenceSightings.tenantId, tenantId), or(...keys.map(isKey))))
    .groupBy(prevalenceSightings.kind, prevalenceSightings.key);
  for (const { kind, key, ...aggregates } of rows) {
    if (!isPrevalenceKind(kind)) continue;
    const prevalence = toPrevalence(aggregates);
    if (prevalence) found.set(prevalenceKey(kind, key), prevalence);
  }
  return found;
}

/** The distinct observations across a set of detections' stored events. */
export function observationsOfDetections(detections: { event: unknown }[]): Observation[] {
  const distinct = new Map<string, Observation>();
  for (const d of detections) {
    for (const o of extractObservations(d.event)) distinct.set(prevalenceKey(o.kind, o.key), o);
  }
  return Array.from(distinct.values());
}

/**
 * The triage fact for one key: "seen on N hosts, first <date>". `null` means
 * this tenant has never seen it, which is the answer a triager most wants, so it
 * is said outright rather than left blank.
 */
export function describePrevalence(p: Prevalence | null): string {
  if (!p) return "never seen on this fleet before";
  const hosts = `${p.hostCount} host${p.hostCount === 1 ? "" : "s"}`;
  return `seen on ${hosts}, first ${p.firstSeen.toISOString().slice(0, 10)}`;
}

export type TriageLine = { kind: PrevalenceKind; key: string; label: string; text: string };

export const KIND_LABEL: Record<PrevalenceKind, string> = {
  sha256: "hash",
  image_path: "image",
  transition: "parent → child",
  domain: "domain",
};

/** A long hash or path stays readable; the full value is still in `key`. */
export function shorten(kind: PrevalenceKind, key: string): string {
  if (kind === "sha256") return `${key.slice(0, 12)}…`;
  return key.length > 80 ? `${key.slice(0, 77)}…` : key;
}

/**
 * The triage lines for one detection's observations, rarest first: a key seen on
 * one host (or none) is what a triager needs to see before the ones every host
 * has. `lookedUp` is the case-wide set [`getPrevalenceBatch`] queried
 * ([`lookedUpKeys`] of every detection's observations); only keys in it are
 * rendered, and `omitted` counts the rest rather than showing them as "never
 * seen", which they were not checked for.
 */
export function triageLines(
  observations: Observation[],
  found: Map<string, Prevalence>,
  lookedUp: Set<string>
): { lines: TriageLine[]; omitted: number } {
  const shown = observations.filter((o) => lookedUp.has(prevalenceKey(o.kind, o.key)));
  const lines = shown
    .map((o) => ({ o, p: found.get(prevalenceKey(o.kind, o.key)) ?? null }))
    .sort((a, b) => (a.p?.hostCount ?? 0) - (b.p?.hostCount ?? 0))
    .map(({ o, p }) => ({
      kind: o.kind,
      key: o.key,
      label: `${KIND_LABEL[o.kind]} ${shorten(o.kind, o.key)}`,
      text: describePrevalence(p),
    }));
  return { lines, omitted: observations.length - shown.length };
}

/** Row cap per tenant beyond which the oldest-seen sightings are dropped. */
export const DEFAULT_MAX_ROWS_PER_TENANT = 5_000_000;
/** A sighting not renewed for this long is dropped; if it returns it is "first seen" again. */
export const DEFAULT_RETENTION_DAYS = 180;

export type PruneResult = { expired: number; overCap: number };

/**
 * Bounds the sightings table. Every uploaded event is counted, and an enrolled
 * agent chooses its own paths and domains, so without this the table grows with
 * the number of *distinct* keys anyone can invent. Two rules:
 *
 * 1. Age: drop sightings whose `last_seen` is older than `olderThan`.
 * 2. Size: for a tenant still over `maxRowsPerTenant`, drop the oldest-seen rows
 *    down to the cap, so one tenant flooding the table cannot starve the rest.
 */
export async function prunePrevalence(
  db: Executor,
  opts: { olderThan: Date; maxRowsPerTenant: number }
): Promise<PruneResult> {
  const expired = (await db.delete(prevalenceSightings).where(lt(prevalenceSightings.lastSeen, opts.olderThan))).rowCount ?? 0;

  let overCap = 0;
  const perTenant = await db
    .select({ tenantId: prevalenceSightings.tenantId, rows: count() })
    .from(prevalenceSightings)
    .groupBy(prevalenceSightings.tenantId);
  for (const { tenantId, rows } of perTenant) {
    if (rows <= opts.maxRowsPerTenant) continue;
    overCap += await deleteOldestPastCap(db, tenantId, opts.maxRowsPerTenant);
  }
  return { expired, overCap };
}

/** Keeps the tenant's newest `cap` sightings; everything past that offset goes. Returns how many went. */
async function deleteOldestPastCap(db: Executor, tenantId: string, cap: number): Promise<number> {
  const pastCap = db
    .select({ id: prevalenceSightings.id })
    .from(prevalenceSightings)
    .where(eq(prevalenceSightings.tenantId, tenantId))
    .orderBy(desc(prevalenceSightings.lastSeen), prevalenceSightings.id)
    .offset(cap);
  return (await db.delete(prevalenceSightings).where(inArray(prevalenceSightings.id, pastCap))).rowCount ?? 0;
}
