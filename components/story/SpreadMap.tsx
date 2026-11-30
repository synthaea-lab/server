import type { SpreadHost } from "@/lib/cases/spread";
import { severityTone } from "@/lib/ui/tone";
import { formatTime } from "@/lib/ui/time";
import { curve, fit, TONE_FILL } from "./svg";

const WIDTH = 1000;
const ENTITY_WIDTH = 300;
const HOST_WIDTH = 300;
const ROW = 58;
const BOX = 44;

export type SpreadEntity = { kind: string; label: string; value: string };

/**
 * The shared file or account at the center, and every host it reached, in the order it reached
 * them: the first host is where to look for how it got in.
 */
export function SpreadMap({ entities, hosts, hostname }: { entities: SpreadEntity[]; hosts: SpreadHost[]; hostname: (id: string) => string }) {
  if (hosts.length === 0) return null;
  const height = Math.max(hosts.length * ROW, entities.length * ROW);
  const hostX = WIDTH - HOST_WIDTH;
  const entityTop = (height - entities.length * ROW) / 2;
  const entityMid = entityTop + (entities.length * ROW) / 2 - (ROW - BOX) / 2;
  return (
    <figure aria-label="Spread map" className="rounded-lg border border-line bg-canvas p-4">
      <svg viewBox={`0 0 ${WIDTH} ${height}`} className="h-auto w-full" role="img" aria-label="The shared entity and the hosts it reached, first host on top">
        {hosts.map((host, index) => (
          <g key={`link-${host.agentId}`}>
            <path d={curve(ENTITY_WIDTH, entityMid, hostX, index * ROW + BOX / 2)} fill="none" className="stroke-fg-subtle" strokeWidth={1.25} />
            <text x={(ENTITY_WIDTH + hostX) / 2} y={(entityMid + index * ROW + BOX / 2) / 2 - 6} textAnchor="middle" className="fill-fg-subtle text-[11px]">
              {index === 0 ? "first · " : ""}
              {formatTime(host.first).slice(11)}
            </text>
          </g>
        ))}
        {entities.map((entity, index) => (
          <g key={entity.value} transform={`translate(0,${entityTop + index * ROW})`}>
            <title>{entity.value}</title>
            <rect width={ENTITY_WIDTH} height={BOX} rx={8} className="fill-accent/10 stroke-accent" strokeWidth={1} />
            <text x={14} y={18} className="fill-accent text-[10px] uppercase tracking-wider">
              {entity.kind}
            </text>
            <text x={14} y={34} className="fill-fg font-mono text-[12px]">
              {fit(entity.label, 38)}
            </text>
          </g>
        ))}
        {hosts.map((host, index) => (
          <a key={host.agentId} href={`/console/hosts/${host.agentId}`}>
            <g transform={`translate(${hostX},${index * ROW})`}>
              <title>{`${hostname(host.agentId)}: ${host.detections} detections, ${formatTime(host.first)} to ${formatTime(host.last)}`}</title>
              <rect width={HOST_WIDTH} height={BOX} rx={8} className="fill-surface stroke-line-strong" strokeWidth={1} />
              <rect width={4} height={BOX - 16} y={8} rx={2} className={TONE_FILL[severityTone(host.worst)]} />
              <text x={14} y={19} className="fill-fg font-mono text-[12px]">
                {fit(hostname(host.agentId), 30)}
              </text>
              <text x={14} y={35} className="fill-fg-muted text-[11px]">
                {host.detections} detection{host.detections === 1 ? "" : "s"} · worst {host.worst}
              </text>
            </g>
          </a>
        ))}
      </svg>
      <figcaption className="mt-3 text-xs text-fg-subtle">What the hosts share, and the hosts it reached, first on top: the first host is where to look for how it got in.</figcaption>
    </figure>
  );
}
