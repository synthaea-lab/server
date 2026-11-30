import { baseName, layoutForest, type LaidOutBox, type ProcessNode } from "@/lib/cases/story";
import { SEVERITY_ORDER, severityTone } from "@/lib/ui/tone";
import { curve, fit, TONE_FILL } from "./svg";

const BOX_WIDTH = 210;
const BOX_HEIGHT = 50;
const COLUMN_GAP = 40;
const ROW_GAP = 14;
const PAD = 2;

const x = (column: number) => PAD + column * (BOX_WIDTH + COLUMN_GAP);
const y = (row: number) => PAD + row * (BOX_HEIGHT + ROW_GAP);

/** The most severe detection of a process, which colors its box. */
function worst(node: ProcessNode): string | null {
  const severities = node.marks.map((mark) => mark.severity);
  return SEVERITY_ORDER.find((severity) => severities.includes(severity)) ?? null;
}

function ProcessBox({ box, hostname }: { box: Extract<LaidOutBox, { kind: "process" }>; hostname: (id: string) => string }) {
  const { node } = box;
  const severity = worst(node);
  const first = node.marks[0];
  const detail = first ? `${first.technique} · ${fit(first.title ?? first.severity, 22)}` : `context · ${hostname(node.hostId)}`;
  const tooltip = [node.image, node.commandLine, node.user && `as ${node.user}`, ...node.marks.map((m) => `${m.technique} ${m.title ?? ""} (${m.severity})`)].filter(Boolean).join("\n");
  const body = (
    <g transform={`translate(${x(box.column)},${y(box.row)})`}>
      <title>{tooltip}</title>
      <rect width={BOX_WIDTH} height={BOX_HEIGHT} rx={8} className={first ? "fill-surface stroke-line-strong" : "fill-canvas stroke-line"} strokeWidth={1} />
      {severity && <rect width={4} height={BOX_HEIGHT - 16} x={0} y={8} rx={2} className={TONE_FILL[severityTone(severity)]} />}
      <text x={14} y={21} className="fill-fg font-mono text-[12px]">
        {fit(baseName(node.image), 22)}
      </text>
      <text x={14} y={38} className={`${first ? "fill-fg-muted" : "fill-fg-subtle"} text-[11px]`}>
        {fit(detail, 31)}
      </text>
      {node.marks.length > 1 && (
        <g transform={`translate(${BOX_WIDTH - 30},12)`}>
          <rect width={22} height={16} rx={8} className="fill-raised" />
          <text x={11} y={12} textAnchor="middle" className="fill-fg text-[10px]">
            {node.marks.length}
          </text>
        </g>
      )}
    </g>
  );
  return first ? <a href={`#detection-${first.id}`}>{body}</a> : body;
}

function TargetBox({ box }: { box: Extract<LaidOutBox, { kind: "target" }> }) {
  return (
    <g transform={`translate(${x(box.column)},${y(box.row) + 9})`}>
      <title>{box.label}</title>
      <rect width={BOX_WIDTH} height={BOX_HEIGHT - 18} rx={6} className="fill-transparent stroke-line-strong" strokeDasharray="4 3" />
      <text x={12} y={20} className="fill-fg-muted font-mono text-[11px]">
        {fit(box.label, 29)}
      </text>
    </g>
  );
}

/**
 * The processes behind a case's detections, parent to child, left to right: which program started
 * which, where each detection fired (a colored edge, the most severe one), and what each process
 * acted on (dashed). A dashed link is a parent guessed from its image, not known by its id.
 */
export function ProcessTree({ roots, hostname }: { roots: ProcessNode[]; hostname: (id: string) => string }) {
  const layout = layoutForest(roots);
  if (layout.boxes.length === 0) return null;
  const width = PAD * 2 + layout.columns * BOX_WIDTH + (layout.columns - 1) * COLUMN_GAP;
  const height = PAD * 2 + layout.rows * BOX_HEIGHT + (layout.rows - 1) * ROW_GAP;
  const position = new Map(layout.boxes.map((box) => [box.id, box]));
  return (
    <figure aria-label="Process tree" className="overflow-x-auto rounded-lg border border-line bg-canvas p-4">
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Which process started which, and where each detection fired">
        {layout.links.map((link) => {
          const from = position.get(link.from);
          const to = position.get(link.to);
          if (!from || !to) return null;
          const toY = y(to.row) + BOX_HEIGHT / 2;
          return (
            <path
              key={`${link.from}->${link.to}`}
              d={curve(x(from.column) + BOX_WIDTH, y(from.row) + BOX_HEIGHT / 2, x(to.column), toY)}
              fill="none"
              className={link.target ? "stroke-line-strong" : "stroke-fg-subtle"}
              strokeWidth={1.25}
              strokeDasharray={link.inferred || link.target ? "4 3" : undefined}
            />
          );
        })}
        {layout.boxes.map((box) => (box.kind === "process" ? <ProcessBox key={box.id} box={box} hostname={hostname} /> : <TargetBox key={box.id} box={box} />))}
      </svg>
      <figcaption className="mt-3 text-xs text-fg-subtle">
        Parent to child, left to right. A colored edge marks a process that raised a detection; a dashed box is what a process acted on; a dashed link is a parent
        guessed from its image path because its own process id is not in the case.
      </figcaption>
    </figure>
  );
}
