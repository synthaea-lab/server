import type { CaseDetail } from "@/lib/cases/detail";
import { eventSummary } from "@/lib/detections/event-summary";
import { detectionTitle } from "@/lib/detections/view";
import { formatTime } from "@/lib/ui/time";
import { KIND_LABEL, shorten } from "@/lib/prevalence/prevalence";
import { HostLink } from "@/components/EntityLinks";
import { SeverityBadge } from "@/components/StateBadges";

type Detection = CaseDetail["detections"][number];
type Prevalence = CaseDetail["prevalence"][string];

/** The process chain of a detection's event, parent to child, with its command line. */
function ProcessChain({ event }: { event: unknown }) {
  const summary = eventSummary(event);
  if (!summary.process && !summary.target) return null;
  return (
    <div className="mt-3 space-y-1 rounded-md border border-line bg-canvas px-3 py-2.5 font-mono text-xs leading-5">
      {summary.parent && <p className="truncate text-fg-subtle" title={summary.parent}>{summary.parent}</p>}
      {summary.process && (
        <p className="truncate text-fg" title={summary.process}>
          {summary.parent && <span className="text-fg-subtle">└ </span>}
          {summary.process}
        </p>
      )}
      {summary.commandLine && <p className="break-all pl-3 text-fg-muted">{summary.commandLine}</p>}
      {summary.target && (
        <p className="break-all text-fg-muted">
          <span className="text-fg-subtle">→ </span>
          {summary.target}
        </p>
      )}
      {summary.user && <p className="text-fg-subtle">as {summary.user}</p>}
    </div>
  );
}

/** How rare what the detection touched is across the fleet; nothing for an event with nothing countable. */
function PrevalenceLines({ triage }: { triage: Prevalence | undefined }) {
  if (!triage || triage.lines.length === 0) return null;
  return (
    <ul className="mt-3 space-y-1 text-xs text-fg-muted" aria-label="Fleet prevalence">
      {triage.lines.map((line) => (
        <li key={`${line.kind}-${line.key}`} title={line.key} className="flex gap-2">
          <span className="w-24 shrink-0 text-fg-subtle">{KIND_LABEL[line.kind]}</span>
          <span className="min-w-0 truncate font-mono text-fg">{shorten(line.kind, line.key)}</span>
          <span className="shrink-0">{line.text}</span>
        </li>
      ))}
      {triage.omitted > 0 && <li className="text-fg-subtle">+{triage.omitted} more not shown</li>}
    </ul>
  );
}

/** One detection of a case: what fired, on which host, the process behind it, and how rare it is. */
export function EvidenceItem({
  detection,
  prevalence,
  hostname,
}: {
  detection: Detection;
  /** Omitted where space is short (the queue's preview): the case's page shows it. */
  prevalence?: Prevalence;
  hostname?: string | null;
}) {
  const title = detectionTitle(detection.meta);
  return (
    <li
      id={`detection-${detection.id}`}
      className="relative scroll-mt-6 rounded-lg border border-line bg-surface p-4 shadow-panel target:border-accent target:ring-2 target:ring-accent/30"
    >
      <span aria-hidden className="absolute -left-[29px] top-5 h-2.5 w-2.5 rounded-full border-2 border-canvas bg-fg-subtle" />
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-fg">{title ?? detection.technique}</p>
          <p className="mt-1 text-xs text-fg-subtle">
            <span className="font-mono">{detection.technique}</span> · {formatTime(detection.timestamp)} · <HostLink id={detection.agentId} hostname={hostname} />
          </p>
        </div>
        <SeverityBadge severity={detection.severity} />
      </div>
      <ProcessChain event={detection.event} />
      <PrevalenceLines triage={prevalence} />
    </li>
  );
}
