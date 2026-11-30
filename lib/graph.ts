import type { PrevalenceKind } from "@/lib/prevalence/prevalence";

/**
 * Fleet entity graph (issue #72): hosts, processes, files (by hash or path),
 * network endpoints/domains, and identities, with the edges between them.
 *
 * Scope, stated plainly: there is no raw-telemetry store yet (`server/datalake`,
 * issue #77) — an ingested event that triggers no rule is counted into fleet
 * prevalence (`lib/prevalence/prevalence.ts`) and then dropped. So this graph is built from
 * the two durable sources that actually exist:
 * - `Detection.event`: a full normalized event, but only for what fired a rule —
 *   enough to render one case's subgraph (a case has few detections).
 * - `PrevalenceSighting`: every execution is counted here regardless of whether
 *   it fired a rule, per `(kind, key, agentId)` — not a full event, but exactly
 *   the host-breadth fact the "everywhere this hash ran" pivot needs.
 *
 * Nothing here is persisted as a graph. Both `caseSubgraph` and `hashPivot`
 * are pure folds over rows already read for another reason, computed fresh
 * every call — the strongest version of "rebuildable from events, never the
 * system of record" is a store that was never written in the first place.
 * Widening to the full event stream is `server/datalake` (#77) first.
 */

export type NodeKind = "host" | "process" | "file" | "network" | "identity";
export type EdgeKind = "spawned" | "opened" | "connected_to" | "resolved" | "logged_in" | "ran_on";

export type NodeRef = { kind: NodeKind; key: string };

export type GraphNode = NodeRef & {
  label: string;
  /** Free-form, kind-specific attributes a console can show on selection. */
  attrs: Record<string, string>;
  /** When this fact about the node was last observed — the merge tie-breaker
   * below, so two foldings of the same facts in a different order agree on
   * which of several labels for the same key is current, not whichever one
   * happened to be seen last in that particular order. */
  at: Date;
};

export type GraphEdge = {
  kind: EdgeKind;
  from: NodeRef;
  to: NodeRef;
  at: Date;
};

export type Graph = { nodes: GraphNode[]; edges: GraphEdge[] };

/** Stable identity for a node, independent of discovery order. */
export function nodeId(node: NodeRef): string {
  return `${node.kind}\u0000${node.key}`;
}

function edgeId(edge: Pick<GraphEdge, "kind" | "from" | "to">): string {
  return `${edge.kind}\u0000${nodeId(edge.from)}\u0000${nodeId(edge.to)}`;
}

/** Windows paths compare case-insensitively; mirrors `lib/prevalence/prevalence.ts`. */
const WINDOWS_PATH = /^([a-z]:\\|\\\\)/i;
function normalizePath(path: string): string {
  return WINDOWS_PATH.test(path) ? path.toLowerCase() : path;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** A process node's key: the execution instance, not the binary (#519's generation
 * stamp when the sensor has one, else the event's own timestamp as a cheap
 * stand-in — collisions need the same host, pid and tick, which a single case's
 * handful of detections will not produce in practice). Two runs of the same
 * binary are two process nodes, linked to the same `file` node. */
function processKey(hostKey: string, pid: unknown, generation: unknown, timestampNs: unknown): string | null {
  if (typeof pid !== "number") return null;
  const tick = typeof generation === "number" ? generation : typeof timestampNs === "number" ? timestampNs : 0;
  return `${hostKey}:${pid}:${tick}`;
}

function fileKey(sha256: unknown, path: unknown): NodeRef | null {
  const sha = nonEmptyString(sha256)?.toLowerCase();
  if (sha) return { kind: "file", key: `sha256:${sha}` };
  const p = nonEmptyString(path);
  return p ? { kind: "file", key: `path:${normalizePath(p)}` } : null;
}

function emptyGraph(): Graph {
  return { nodes: [], edges: [] };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function factNode(ref: NodeRef, label: string, attrs: Record<string, string>, at: Date): GraphNode {
  return { ...ref, label, attrs, at };
}

/** What every per-type extractor below reads from one event. */
type EventContext = {
  hostKey: string;
  host: NodeRef;
  event: Record<string, unknown>;
  meta: Record<string, unknown>;
  /** The acting process's key, when the event names one ([`processKey`]). */
  self: string | null;
  comm: string | null;
  at: Date;
};

type FactExtractor = (context: EventContext) => Graph;

// The host node is pushed only by an extractor that references it (an edge to or
// from it): an event of a type nothing recognizes must yield nothing at all, not a
// lone host node, same tolerance as every other node/edge here.
function hostNode(context: EventContext): GraphNode {
  return factNode(context.host, context.hostKey, {}, context.at);
}

function addImageFile(graph: Graph, context: EventContext, proc: NodeRef, image: string): void {
  const file = fileKey(context.event.sha256, image);
  if (!file) return;
  graph.nodes.push(hostNode(context), factNode(file, image, {}, context.at));
  graph.edges.push(
    { kind: "ran_on", from: file, to: context.host, at: context.at },
    { kind: "opened", from: proc, to: file, at: context.at }
  );
}

function addParentProcess(graph: Graph, context: EventContext, proc: NodeRef): void {
  const { event, meta, at } = context;
  const parentLabel = nonEmptyString(event.parent_image_path) ?? nonEmptyString(event.parent_comm);
  if (!parentLabel || typeof meta.ppid !== "number") return;
  const parentSelf = processKey(context.hostKey, meta.ppid, meta.parent_process_generation, undefined);
  if (!parentSelf) return;
  const parent: NodeRef = { kind: "process", key: parentSelf };
  graph.nodes.push(factNode(parent, parentLabel, {}, at));
  graph.edges.push({ kind: "spawned", from: parent, to: proc, at });
}

function execFacts(context: EventContext): Graph {
  const image = nonEmptyString(context.event.image_path);
  if (!context.self || !image) return emptyGraph();
  const proc: NodeRef = { kind: "process", key: context.self };
  const graph: Graph = {
    nodes: [factNode(proc, image, { comm: context.comm ?? "", image_path: image }, context.at)],
    edges: [],
  };
  addImageFile(graph, context, proc, image);
  addParentProcess(graph, context, proc);
  return graph;
}

/** The acting process labelled by its comm, for the event types that need both. */
function commProcess(context: EventContext): GraphNode | null {
  if (!context.self || !context.comm) return null;
  return factNode({ kind: "process", key: context.self }, context.comm, { comm: context.comm }, context.at);
}

/** One process, one target node and the edge between them. */
function processToTarget(proc: GraphNode, target: GraphNode, kind: EdgeKind): Graph {
  const from: NodeRef = { kind: proc.kind, key: proc.key };
  const to: NodeRef = { kind: target.kind, key: target.key };
  return { nodes: [proc, target], edges: [{ kind, from, to, at: proc.at }] };
}

function fileOpenFacts(context: EventContext): Graph {
  const path = nonEmptyString(context.event.path);
  const proc = commProcess(context);
  if (!proc || !path) return emptyGraph();
  const file = fileKey(undefined, path);
  if (!file) return { nodes: [proc], edges: [] };
  return processToTarget(proc, factNode(file, path, {}, context.at), "opened");
}

function connectFacts(context: EventContext): Graph {
  const daddr = nonEmptyString(context.event.daddr);
  const dport = context.event.dport;
  const proc = commProcess(context);
  if (!proc || !daddr || (typeof dport !== "number" && typeof dport !== "string")) return emptyGraph();
  const endpoint = factNode({ kind: "network", key: `tcp:${daddr}:${dport}` }, `${daddr}:${dport}`, {}, context.at);
  return processToTarget(proc, endpoint, "connected_to");
}

function dnsQueryFacts(context: EventContext): Graph {
  const query = nonEmptyString(context.event.query)?.toLowerCase().replace(/\.$/, "");
  const proc = commProcess(context);
  if (!proc || !query) return emptyGraph();
  return processToTarget(proc, factNode({ kind: "network", key: `dns:${query}` }, query, {}, context.at), "resolved");
}

function identityLoggedIn(context: EventContext, user: string, attrs: Record<string, string>): Graph {
  const identity: NodeRef = { kind: "identity", key: user };
  return {
    nodes: [hostNode(context), factNode(identity, user, attrs, context.at)],
    edges: [{ kind: "logged_in", from: identity, to: context.host, at: context.at }],
  };
}

function sessionFacts(context: EventContext): Graph {
  const user = nonEmptyString(context.event.target_user);
  return user ? identityLoggedIn(context, user, {}) : emptyGraph();
}

// A logon the host accepted (Linux sshd `Accepted`, Windows 4624), as FIRST-SEEN-LOGON and
// ODD-HOUR-LOGON (T1078) carry it. Never a failed logon, whose
// user name is text the attacker picked, and never `explicit_credentials` / `privileged_session`
// (`su`, `sudo -u`, a successful `sudo`): an attacker already on the host chooses the account
// they name there. Both would make an identity a way to link hosts on demand.
function authFacts(context: EventContext): Graph {
  const { event } = context;
  const user = event.outcome === "success" && event.kind === "logon" ? nonEmptyString(event.target_user) : null;
  if (!user) return emptyGraph();
  // The Windows SID names the account in every language; the name does not (`Système`).
  const sid = nonEmptyString(event.target_user_sid);
  return identityLoggedIn(context, user, sid ? { sid } : {});
}

/** A `Map`, not an object literal: an attacker-chosen `type` such as `"constructor"` must not
 * resolve to an inherited property. */
const EXTRACTORS = new Map<unknown, FactExtractor>([
  ["exec", execFacts],
  ["file_open", fileOpenFacts],
  ["connect", connectFacts],
  ["dns_query", dnsQueryFacts],
  ["session", sessionFacts],
  ["auth", authFacts],
]);

/**
 * Graph facts implied by one event on one host. Pure and tolerant, same
 * discipline as `lib/prevalence/prevalence.ts`'s `extractObservations`: an event of a
 * shape this does not recognize yields nothing, never an error — this runs
 * on an attacker-influenced `Detection.event` after the event is already
 * stored.
 */
export function extractGraphFacts(hostKey: string, event: unknown, at: Date): Graph {
  const record = asRecord(event);
  const extractor = record ? EXTRACTORS.get(record.type) : undefined;
  if (!record || !extractor) return emptyGraph();
  const meta = asRecord(record.meta) ?? {};
  return extractor({
    hostKey,
    host: { kind: "host", key: hostKey },
    event: record,
    meta,
    self: processKey(hostKey, meta.pid, meta.process_generation, meta.timestamp_ns),
    comm: nonEmptyString(meta.comm),
    at,
  });
}

/** Picks the fact that should win a merge tie: the later `at`, or — when two
 * facts about the same node/edge key carry the same `at` (two detections
 * sharing a timestamp; a Windows path that differs only by case sharing a
 * key but not a label) — the one whose label sorts first. Order-independent
 * either way, unlike "whichever came first in `parts`"; without this, two
 * foldings of the same facts in a different order could disagree on which
 * label a tied node keeps, breaking the very property `mergeGraphs` exists
 * to guarantee.
 */
function wins<T extends { at: Date; label: string }>(candidate: T, incumbent: T): boolean {
  if (candidate.at.getTime() !== incumbent.at.getTime()) return candidate.at > incumbent.at;
  return candidate.label < incumbent.label;
}

/** Folds many per-host events into one deduplicated graph: for a repeated
 * node or edge, the fact with the latest `at` wins (ties broken by label,
 * see [`wins`]) — deterministic regardless of the order `parts` is given
 * in, unlike picking whichever happened to be seen last in that particular
 * iteration. */
export function mergeGraphs(parts: Graph[]): Graph {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  for (const part of parts) {
    for (const node of part.nodes) {
      const id = nodeId(node);
      const seen = nodes.get(id);
      if (!seen || wins(node, seen)) nodes.set(id, node);
    }
    for (const edge of part.edges) {
      const id = edgeId(edge);
      const seen = edges.get(id);
      // Edges carry no label; a tie just keeps the incumbent, which is fine
      // since an edge's fields are entirely determined by its id (kind +
      // endpoints) — there is nothing left for a tie to disagree about.
      if (!seen || edge.at > seen.at) edges.set(id, edge);
    }
  }
  return { nodes: Array.from(nodes.values()), edges: Array.from(edges.values()) };
}

/**
 * A case's subgraph: every node and edge implied by its detections' events.
 * Computed fresh from the rows the caller already fetched for the case —
 * nothing is read or written beyond that.
 */
export function caseSubgraph(detections: { agentId: string; event: unknown; timestamp: Date }[]): Graph {
  return mergeGraphs(detections.map((d) => extractGraphFacts(d.agentId, d.event, d.timestamp)));
}

/**
 * The pivot kinds that actually name one entity. `transition` is excluded on
 * purpose (see [`hashPivot`]'s doc) — a `PrevalenceKind`-typed `kind` the
 * route hasn't checked yet does not satisfy this at compile time, so the
 * route is forced to reject `transition` before it can reach `hashPivot`.
 */
export type PivotKind = Exclude<PrevalenceKind, "transition">;

/** Whether a prevalence kind names one entity, so a pivot can be drawn for it. */
export function isPivotKind(kind: PrevalenceKind): kind is PivotKind {
  return kind !== "transition";
}

/**
 * "Everywhere this hash ran": one `file` node and one `host` node per agent
 * that showed it, from already-queried `PrevalenceSighting` rows for a single
 * `(kind, key)` — cheaper and wider than replaying `Detection` rows, since
 * prevalence counts every execution, not just the ones that fired a rule.
 * `kind` is widened beyond `sha256` to `image_path`/`domain`, rendered as a
 * `file`/`network` node respectively — same two node kinds `extractGraphFacts`
 * uses for them, and the **same key format**: a `sha256`/`image_path` subject
 * is keyed `sha256:<hash>`/`path:<normalized path>`, not `${kind}:${key}` —
 * otherwise a pivot's file node can never join the matching node in a case
 * subgraph (`path` is what `extractGraphFacts`/`fileKey` actually key files
 * by; `sha256:`/`path:` are the only two file-key shapes anywhere in this
 * module). `transition` is excluded by [`PivotKind`]: its key is a
 * `"parent -> child"` pair (`lib/prevalence/prevalence.ts`), not one entity, so there is
 * no single node it could legitimately become.
 */
export function hashPivot(
  kind: PivotKind,
  key: string,
  sightings: { agentId: string; firstSeen: Date; lastSeen: Date; count: number }[]
): Graph {
  const subject: NodeRef =
    kind === "domain"
      ? { kind: "network", key: `dns:${key}` }
      : kind === "image_path"
        ? { kind: "file", key: `path:${key}` }
        : { kind: "file", key: `sha256:${key}` };
  const latest = sightings.reduce((max, s) => (s.lastSeen > max ? s.lastSeen : max), sightings[0]?.lastSeen ?? new Date(0));
  const nodes: GraphNode[] = [{ ...subject, label: key, attrs: { kind }, at: latest }];
  const edges: GraphEdge[] = [];
  for (const s of sightings) {
    const host: NodeRef = { kind: "host", key: s.agentId };
    nodes.push({ ...host, label: s.agentId, attrs: {}, at: s.lastSeen });
    edges.push({ kind: "ran_on", from: subject, to: host, at: s.lastSeen });
  }
  return { nodes, edges };
}

/** Narrows a `Graph` to what a console needs to draw it, in a stable order
 * (nodes by id, edges by id) so two computations of the same facts compare
 * equal regardless of input order — the property `rebuildGraph` tests. */
export function sortGraph(graph: Graph): Graph {
  return {
    nodes: [...graph.nodes].sort((a, b) => nodeId(a).localeCompare(nodeId(b))),
    edges: [...graph.edges].sort((a, b) => edgeId(a).localeCompare(edgeId(b))),
  };
}
