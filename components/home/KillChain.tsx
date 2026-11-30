import { TACTICS, type TacticId } from "@/lib/attack/tactics";
import type { Tone } from "@/lib/ui/tone";
import { TONE_DOT } from "@/components/ui/tone-classes";

/**
 * How far an attack got: one segment per ATT&CK tactic, in the order of an intrusion, lit for the
 * tactics its detections reached. The furthest one is named beside the bar.
 */
export function KillChain({ reached, tone }: { reached: TacticId[]; tone: Tone }) {
  const lit = new Set(reached);
  const furthest = [...TACTICS].reverse().find((tactic) => lit.has(tactic.id));
  return (
    <span className="flex items-center gap-3">
      <span className="flex gap-0.5" role="img" aria-label={`Reached: ${TACTICS.filter((t) => lit.has(t.id)).map((t) => t.name).join(", ") || "no known stage"}`}>
        {TACTICS.map((tactic) => (
          <span key={tactic.id} title={tactic.name} className={`h-3 w-2 rounded-[2px] ${lit.has(tactic.id) ? TONE_DOT[tone] : "bg-fg/10"}`} />
        ))}
      </span>
      <span className="truncate text-xs text-fg-muted">{furthest ? furthest.name : "stage unknown"}</span>
    </span>
  );
}
