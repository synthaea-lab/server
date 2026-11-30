import { eventSummary } from "@/lib/detections/event-summary";
import { detectionTitle } from "@/lib/detections/view";

/**
 * The story of a case, as the diagrams on its page draw it: the processes behind its detections as
 * a tree (who started what), what each process acted on, and where each detection fired. Pure.
 *
 * A child joins its parent by process id on the same host when the parent is in the case. When it
 * is not (its own events raised no detection), the child joins the newest earlier process of the
 * same host whose image is the child's parent image: a guess, marked `inferred` and drawn dashed.
 * Otherwise the parent is a node of its own, known only by its image.
 */

export type StoryDetection = { id: string; agentId: string; timestamp: Date; technique: string; severity: string; event: unknown; meta?: unknown };

export type StoryMark = { id: string; technique: string; severity: string; title: string | null; at: Date };

export type ProcessNode = {
  key: string;
  hostId: string;
  image: string;
  user: string | null;
  commandLine: string | null;
  marks: StoryMark[];
  /** What the process acted on: a file, an address, a domain. */
  targets: string[];
  children: ProcessNode[];
  /** How this node joined its parent: by process id, or guessed from the parent's image. */
  link: "pid" | "inferred" | null;
  firstAt: Date;
};

type Meta = { pid: number | null; ppid: number | null };

function metaOf(event: unknown): Meta {
  const meta = typeof event === "object" && event !== null ? ((event as Record<string, unknown>).meta as Record<string, unknown> | undefined) : undefined;
  const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  return { pid: number(meta?.pid), ppid: number(meta?.ppid) };
}

const sameImage = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The last part of a path, as a node's name: `C:\Windows\System32\cmd.exe` → `cmd.exe`. */
export function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

class Forest {
  private readonly nodes = new Map<string, ProcessNode>();
  private readonly parentOf = new Map<string, string>();

  node(key: string, hostId: string, image: string, at: Date): ProcessNode {
    const found = this.nodes.get(key);
    if (found) return found;
    const created: ProcessNode = { key, hostId, image, user: null, commandLine: null, marks: [], targets: [], children: [], link: null, firstAt: at };
    this.nodes.set(key, created);
    return created;
  }

  has(key: string): boolean {
    return this.nodes.has(key);
  }

  /** The newest process of `hostId` running `image` that started before `at`, other than `except`. */
  byImage(hostId: string, image: string, at: Date, except: string): ProcessNode | null {
    let best: ProcessNode | null = null;
    for (const node of Array.from(this.nodes.values())) {
      if (node.key === except || node.hostId !== hostId || !sameImage(node.image, image) || node.firstAt > at) continue;
      if (!best || node.firstAt > best.firstAt) best = node;
    }
    return best;
  }

  join(child: ProcessNode, parent: ProcessNode, link: "pid" | "inferred") {
    if (this.parentOf.has(child.key) || child.key === parent.key || this.isAncestor(child.key, parent.key)) return;
    this.parentOf.set(child.key, parent.key);
    child.link = link;
    parent.children.push(child);
  }

  private isAncestor(candidate: string, of: string): boolean {
    for (let key: string | undefined = of; key; key = this.parentOf.get(key)) if (key === candidate) return true;
    return false;
  }

  roots(): ProcessNode[] {
    return Array.from(this.nodes.values()).filter((node) => !this.parentOf.has(node.key));
  }
}

/** The process trees of a case's detections, oldest root first. */
export function processForest(detections: StoryDetection[]): ProcessNode[] {
  const forest = new Forest();
  const ordered = [...detections].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
  for (const detection of ordered) {
    const summary = eventSummary(detection.event);
    const { pid, ppid } = metaOf(detection.event);
    const key = `${detection.agentId}:${pid ?? `detection-${detection.id}`}`;
    const node = forest.node(key, detection.agentId, summary.process ?? summary.type, detection.timestamp);
    node.user ??= summary.user;
    node.commandLine ??= summary.commandLine;
    node.marks.push({ id: detection.id, technique: detection.technique, severity: detection.severity, title: detectionTitle(detection.meta), at: detection.timestamp });
    if (summary.target && !node.targets.includes(summary.target)) node.targets.push(summary.target);
    joinParent(forest, node, detection, summary.parent, ppid);
  }
  return forest.roots().sort((a, b) => a.firstAt.getTime() - b.firstAt.getTime());
}

function joinParent(forest: Forest, node: ProcessNode, detection: StoryDetection, parentImage: string | null, ppid: number | null) {
  const parentKey = ppid === null ? null : `${detection.agentId}:${ppid}`;
  if (parentKey && forest.has(parentKey)) {
    forest.join(node, forest.node(parentKey, detection.agentId, parentImage ?? `pid ${ppid}`, detection.timestamp), "pid");
    return;
  }
  if (!parentImage) return;
  const guessed = forest.byImage(detection.agentId, parentImage, detection.timestamp, node.key);
  if (guessed) {
    forest.join(node, guessed, "inferred");
    return;
  }
  const placeholder = forest.node(parentKey ?? `${detection.agentId}:image:${parentImage.toLowerCase()}`, detection.agentId, parentImage, detection.timestamp);
  forest.join(node, placeholder, "pid");
}

/** One box of the drawn tree: a process, or a thing a process acted on. */
export type LaidOutBox =
  | { kind: "process"; id: string; node: ProcessNode; column: number; row: number }
  | { kind: "target"; id: string; label: string; column: number; row: number };

export type LaidOutLink = { from: string; to: string; inferred: boolean; target: boolean };

export type TreeLayout = { boxes: LaidOutBox[]; links: LaidOutLink[]; columns: number; rows: number };

/**
 * The forest laid out left to right: a column per generation, a row per leaf, a parent on the row
 * of its first child, so the eye reads a chain along one line. Targets are leaves of their process.
 */
export function layoutForest(roots: ProcessNode[]): TreeLayout {
  const boxes: LaidOutBox[] = [];
  const links: LaidOutLink[] = [];
  let nextRow = 0;
  let columns = 0;

  const place = (node: ProcessNode, column: number): number => {
    columns = Math.max(columns, column + 1);
    const childRows: number[] = [];
    for (const child of node.children) {
      childRows.push(place(child, column + 1));
      links.push({ from: node.key, to: child.key, inferred: child.link === "inferred", target: false });
    }
    node.targets.forEach((target, index) => {
      const id = `${node.key}->${index}`;
      const row = nextRow++;
      childRows.push(row);
      columns = Math.max(columns, column + 2);
      boxes.push({ kind: "target", id, label: target, column: column + 1, row });
      links.push({ from: node.key, to: id, inferred: false, target: true });
    });
    const row = childRows.length > 0 ? childRows[0] : nextRow++;
    boxes.push({ kind: "process", id: node.key, node, column, row });
    return row;
  };

  for (const root of roots) place(root, 0);
  return { boxes, links, columns, rows: nextRow };
}

/** Where a moment sits on a timeline from `start` to `end`, as a fraction; one moment sits in the middle. */
export function timeFraction(at: Date, start: Date, end: Date): number {
  const span = end.getTime() - start.getTime();
  return span <= 0 ? 0.5 : (at.getTime() - start.getTime()) / span;
}

/** A label of a timeline lane: the first of a run of points too close to label apart, and how many more it stands for. */
export type LaneLabel = { index: number; more: number };

/**
 * Which points of one lane get a label, given their positions in drawing order (left to right):
 * a point closer than `minGap` to the one that opened the current label joins it. A real run
 * fires many detections in one second; labelling each drew them on top of each other.
 */
export function laneLabels(positions: number[], minGap: number): LaneLabel[] {
  const labels: LaneLabel[] = [];
  let opener: number | null = null;
  positions.forEach((x, index) => {
    const current = labels[labels.length - 1];
    if (opener !== null && current && x - opener < minGap) {
      current.more += 1;
      return;
    }
    labels.push({ index, more: 0 });
    opener = x;
  });
  return labels;
}
