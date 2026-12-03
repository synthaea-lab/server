import Link from "next/link";
import type { HostPosture } from "@/lib/fleet/posture";
import { TACTICS } from "@/lib/attack/tactics";
import { severityTone, type Tone } from "@/lib/ui/tone";
import { FLEET_STATUS_LABEL, FLEET_STATUS_TONE } from "@/lib/fleet/view";
import { formatAge } from "@/lib/ui/time";
import { TONE_DOT } from "@/components/ui/tone-classes";

const FILLED: Record<Tone, string> = {
  neutral: "border-line bg-surface",
  accent: "border-accent/50 bg-accent/10",
  info: "border-info/50 bg-info/10",
  success: "border-line bg-surface",
  caution: "border-caution/50 bg-caution/10",
  warning: "border-warning/50 bg-warning/10",
  danger: "border-danger/60 bg-danger/15",
};

/** What a tile says under the host's name: the attack and how far it got, or the host's health. */
function tileState(host: HostPosture, now: Date): { tone: Tone; line: string; filled: boolean } {
  if (host.threat) {
    const furthest = [...TACTICS].reverse().find((tactic) => host.tactics.includes(tactic.id));
    // An attacked host that also stopped reporting is the worst case: say both.
    const silent = host.agent.status === "silent" ? " · silent" : "";
    return { tone: severityTone(host.threat), line: `${host.threat} · ${furthest?.name ?? "stage unknown"}${silent}`, filled: true };
  }
  const { status } = host.agent;
  if (status === "silent") {
    const { lastSeen } = host.agent;
    return { tone: "danger", line: lastSeen ? `silent ${formatAge(new Date(lastSeen), now)}` : "silent · never reported", filled: false };
  }
  return { tone: FLEET_STATUS_TONE[status], line: FLEET_STATUS_LABEL[status], filled: false };
}

/**
 * Every host as one tile, the ones under attack first and filled with their threat's color, then
 * the ones not reporting well, then the healthy ones: the fleet at a glance, and who is under attack.
 */
export function FleetMap({ hosts, now }: { hosts: HostPosture[]; now: Date }) {
  return (
    <ul aria-label="Fleet map" className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
      {hosts.map((host) => {
        const state = tileState(host, now);
        return (
          <li key={host.agent.id}>
            <Link
              href={`/console/hosts/${host.agent.id}`}
              className={`block rounded-lg border px-3 py-2.5 transition-colors hover:border-line-strong ${state.filled ? FILLED[state.tone] : "border-line bg-surface"}`}
            >
              <span className="flex items-center gap-2">
                <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${TONE_DOT[state.tone]} ${host.threat ? "animate-pulse" : ""}`} />
                <span className="truncate font-mono text-xs font-medium text-fg">{host.agent.hostname ?? host.agent.id.slice(0, 8)}</span>
              </span>
              <span className={`mt-1 block truncate pl-4 text-2xs ${state.filled ? "text-fg-muted" : "text-fg-subtle"}`}>{state.line}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
