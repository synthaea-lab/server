import { laneLabels, timeFraction } from "@/lib/cases/story";
import { severityTone } from "@/lib/ui/tone";
import { formatTime } from "@/lib/ui/time";
import { TONE_FILL } from "./svg";

export type TimelinePoint = { id: string; at: Date; label: string; severity: string; lane: string };

const WIDTH = 1000;
const LANE_HEIGHT = 44;
const LEFT = 140;
const RIGHT = 56;
const TOP = 8;
/** The narrowest space a label needs, in viewBox units: closer dots share one label. */
const LABEL_GAP = 70;

/**
 * Detections on one time axis, a lane per host: the order things happened in, and for a fleet case
 * how it spread from host to host. Labels alternate above and below their dot so neighbors do not
 * cover each other; the full line is in each dot's tooltip.
 */
export function Timeline({ points, laneLabel }: { points: TimelinePoint[]; laneLabel: (lane: string) => string }) {
  if (points.length === 0) return null;
  const lanes = Array.from(new Set(points.map((p) => p.lane)));
  const times = points.map((p) => p.at.getTime());
  const start = new Date(Math.min(...times));
  const end = new Date(Math.max(...times));
  const height = TOP + lanes.length * LANE_HEIGHT + 28;
  const xOf = (at: Date) => LEFT + timeFraction(at, start, end) * (WIDTH - LEFT - RIGHT);
  return (
    <figure aria-label="Timeline" className="rounded-lg border border-line bg-canvas p-4">
      <svg viewBox={`0 0 ${WIDTH} ${height}`} className="h-auto w-full" role="img" aria-label="When each detection fired, by host">
        {lanes.map((lane, index) => {
          const laneY = TOP + index * LANE_HEIGHT + LANE_HEIGHT / 2;
          return (
            <g key={lane}>
              <text x={0} y={laneY + 4} className="fill-fg-muted font-mono text-[12px]">
                {laneLabel(lane).slice(0, 18)}
              </text>
              <line x1={LEFT} x2={WIDTH - RIGHT} y1={laneY} y2={laneY} className="stroke-line" strokeWidth={1} />
              <LaneDots points={points.filter((p) => p.lane === lane)} laneY={laneY} xOf={xOf} />
            </g>
          );
        })}
        <text x={LEFT} y={height - 6} className="fill-fg-subtle text-[11px]">
          {formatTime(start)}
        </text>
        <text x={WIDTH - RIGHT} y={height - 6} textAnchor="end" className="fill-fg-subtle text-[11px]">
          {formatTime(end)}
        </text>
      </svg>
    </figure>
  );
}

/**
 * One lane's dots, oldest first, and its labels: a run of dots too close to label apart gets
 * one label, "T1059.004 +3", above or below in turn. Every dot keeps its full tooltip.
 */
function LaneDots({ points, laneY, xOf }: { points: TimelinePoint[]; laneY: number; xOf: (at: Date) => number }) {
  const ordered = [...points].sort((a, b) => a.at.getTime() - b.at.getTime());
  const labels = laneLabels(ordered.map((p) => xOf(p.at)), LABEL_GAP);
  return (
    <>
      {ordered.map((p) => (
        <a key={p.id} href={`#detection-${p.id}`}>
          <title>{`${formatTime(p.at)} · ${p.label} (${p.severity})`}</title>
          <circle cx={xOf(p.at)} cy={laneY} r={5} className={`${TONE_FILL[severityTone(p.severity)]} stroke-canvas`} strokeWidth={2} />
        </a>
      ))}
      {labels.map((label, i) => {
        const point = ordered[label.index];
        return (
          <text key={point.id} x={xOf(point.at)} y={i % 2 === 0 ? laneY - 10 : laneY + 18} textAnchor="middle" className="fill-fg-subtle font-mono text-[10px]">
            {point.label}
            {label.more > 0 && ` +${label.more}`}
          </text>
        );
      })}
    </>
  );
}
