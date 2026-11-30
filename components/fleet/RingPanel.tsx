import type { RingStatus } from "@/lib/content/rings";
import { NON_ADMIN_NOTE } from "@/lib/content/ring-actions";
import { ROLLOUT_LABEL, ROLLOUT_TONE, rolloutSummary } from "@/lib/content/ring-view";
import { formatTime } from "@/lib/ui/time";
import RingControls from "@/components/RingControls";
import { Badge } from "@/components/ui/Badge";
import { Footnote, Panel, Section } from "@/components/ui/Page";

/** Content rollout per ring next to the health of the agents in it, with halt and roll back for an admin. */
export function RingPanel({ rings, truncated, isAdmin }: { rings: RingStatus[]; truncated: boolean; isAdmin: boolean }) {
  return (
    <Section
      title="Content rings"
      description="A release reaches canary_0, canary_1 and canary_2 before prod. Halting a ring stops new content there; rolling back offers the previous release again."
      label="Content rings"
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {rings.map((ring) => (
          <Panel key={ring.ring} className="flex flex-col p-4">
            <div className="flex items-center justify-between">
              <span className="font-mono text-sm font-medium text-fg">{ring.ring}</span>
              <Badge tone={ROLLOUT_TONE[ring.rollout]} dot>
                {ROLLOUT_LABEL[ring.rollout]}
              </Badge>
            </div>
            <p className="mt-3 text-xs text-fg-muted">{rolloutSummary(ring, formatTime)}</p>
            <p className="mt-1 text-xs text-fg-subtle">
              {ring.agents} agent{ring.agents === 1 ? "" : "s"}
              {ring.byStatus.silent > 0 && `, ${ring.byStatus.silent} silent`}
              {ring.byStatus.degraded > 0 && `, ${ring.byStatus.degraded} degraded`}
            </p>
            {isAdmin && (
              <RingControls ring={ring.ring} rollout={ring.rollout} servedVersion={ring.servedVersion} hasEarlierRelease={ring.hasEarlierRelease} />
            )}
          </Panel>
        ))}
      </div>
      {!isAdmin && <Footnote>{NON_ADMIN_NOTE}</Footnote>}
      {truncated && <Footnote>Agent counts cover the {rings.reduce((n, r) => n + r.agents, 0)} most recently seen agents only.</Footnote>}
    </Section>
  );
}
