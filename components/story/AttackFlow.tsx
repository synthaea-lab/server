import { byTactic, tacticUrl } from "@/lib/attack/tactics";
import { severityTone } from "@/lib/ui/tone";
import { formatTime } from "@/lib/ui/time";
import { Dot } from "@/components/ui/Badge";

type Step = { id: string; technique: string; severity: string; title: string | null; timestamp: Date };

/**
 * The case's detections as the stages of an intrusion (MITRE ATT&CK tactics), in the order an
 * attack goes through them: what the attacker got to, at a glance, before the detail.
 */
export function AttackFlow({ steps }: { steps: Step[] }) {
  const stages = byTactic(steps);
  if (stages.length === 0) return null;
  return (
    <figure aria-label="Attack stages">
      <ol className="flex gap-2 overflow-x-auto pb-1">
        {stages.map((stage, index) => (
          <li key={stage.name} className="flex shrink-0 items-stretch gap-2">
            <div className="w-56 rounded-lg border border-line bg-surface p-3 shadow-panel">
              <p className="text-2xs font-medium uppercase tracking-wider text-fg-subtle">
                {index + 1}. {stage.name}
              </p>
              <ul className="mt-2 space-y-2">
                {stage.items.map((step) => (
                  <li key={step.id}>
                    <a href={`#detection-${step.id}`} className="group block">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-fg group-hover:text-accent">
                        <Dot tone={severityTone(step.severity)} />
                        <span className="truncate">{step.title ?? step.technique}</span>
                      </span>
                      <span className="mt-0.5 block pl-3.5 font-mono text-2xs text-fg-subtle">
                        {step.technique} · {formatTime(step.timestamp).slice(11)}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
              {stage.tactic && (
                <a href={tacticUrl(stage.tactic)} target="_blank" rel="noreferrer" className="mt-2 block text-2xs text-fg-subtle hover:text-accent">
                  ATT&amp;CK {stage.tactic} ↗
                </a>
              )}
            </div>
            {index < stages.length - 1 && (
              <span aria-hidden className="flex items-center text-fg-subtle">
                →
              </span>
            )}
          </li>
        ))}
      </ol>
      <figcaption className="mt-2 text-xs text-fg-subtle">The detections by attack stage (MITRE ATT&amp;CK tactic), in the order an intrusion goes through them.</figcaption>
    </figure>
  );
}
