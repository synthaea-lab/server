import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { loadCaseDetail } from "@/lib/cases/detail";
import type { CaseDetail } from "@/lib/cases/detail";
import { formatAge, formatTime } from "@/lib/ui/time";
import { NoOrganization } from "@/components/NoOrganization";
import { GenerateNarrativeButton } from "@/components/GenerateNarrativeButton";
import { CaseStatusBadge, SeverityBadge } from "@/components/StateBadges";
import { Badge } from "@/components/ui/Badge";
import { DefinitionList } from "@/components/ui/DefinitionList";
import { PageHeader, Panel, Section } from "@/components/ui/Page";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Case" };

export default async function CaseDetailPage({ params }: { params: { id: string } }) {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const { tenantId } = caller;

  const detail = await loadCaseDetail(prisma, tenantId, params.id);
  if (!detail) notFound();

  const { case: case_, detections } = detail;
  const now = new Date();
  const techniques = Array.from(new Set(detections.map((d) => d.technique)));
  const hosts = new Set(detections.map((d) => d.agentId)).size;

  return (
    <div>
      <PageHeader
        back={{ href: "/console/cases", label: "Cases" }}
        title={case_.title}
        meta={
          <>
            <SeverityBadge severity={case_.severity} />
            <CaseStatusBadge status={case_.status} />
            <span className="text-xs text-fg-subtle">
              Opened <span title={formatTime(case_.createdAt)}>{formatAge(case_.createdAt, now)}</span>
            </span>
          </>
        }
        description={case_.description}
      />

      <DefinitionList
        items={[
          { term: "Detections", value: <span className="tabular-nums">{detections.length}</span> },
          { term: "Hosts", value: <span className="tabular-nums">{hosts}</span> },
          {
            term: "Techniques",
            value: techniques.length ? (
              <span className="flex flex-wrap gap-1.5">
                {techniques.map((t) => (
                  <Badge key={t}>
                    <span className="font-mono">{t}</span>
                  </Badge>
                ))}
              </span>
            ) : (
              "–"
            ),
          },
          { term: "Opened", value: formatTime(case_.createdAt) },
          { term: "Updated", value: formatTime(case_.updatedAt) },
        ]}
      />

      <NarrativePanel detail={detail} />

      <Section title={`Evidence (${detections.length})`} description="The detections of this case, newest first, with how rare what they touched is across the fleet.">
        <ol className="relative space-y-3 border-l border-line pl-6">
          {detections.map((detection) => (
            <li
              key={detection.id}
              id={`detection-${detection.id}`}
              className="relative scroll-mt-6 rounded-lg border border-line bg-surface p-4 shadow-panel target:border-accent target:ring-2 target:ring-accent/30"
            >
              <span aria-hidden className="absolute -left-[29px] top-5 h-2.5 w-2.5 rounded-full border-2 border-canvas bg-fg-subtle" />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-sm font-medium text-fg">{detection.technique}</span>
                <SeverityBadge severity={detection.severity} />
              </div>
              <p className="mt-1 text-xs text-fg-subtle">
                {formatTime(detection.timestamp)} · host <span className="font-mono" title={detection.agentId}>{detection.agentId.slice(0, 8)}</span>
              </p>
              <PrevalenceLines triage={detail.prevalence[detection.id]} />
            </li>
          ))}
        </ol>
      </Section>
    </div>
  );
}

/** The assisted summary of the case, its model and its citations, or the button to draft one. */
function NarrativePanel({ detail }: { detail: CaseDetail }) {
  const { narrative } = detail;
  const citations = narrative?.citations ?? [];
  return (
    <Section label="Narrative">
      <Panel className="mt-8 overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-line bg-accent/[0.06] px-4 py-3">
          <div className="flex items-center gap-2">
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-accent" />
            <h2 className="text-sm font-semibold text-fg">AI narrative</h2>
            <span className="text-xs text-fg-subtle">assisted, verify against the evidence</span>
          </div>
          {narrative && <GenerateNarrativeButton caseId={detail.case.id} label="Regenerate" />}
        </div>
        <div className="px-4 py-4">
          {narrative ? (
            <>
              {narrative.stale && (
                <p className="mb-3 inline-block rounded-md bg-caution/10 px-2 py-1 text-xs font-medium text-caution ring-1 ring-inset ring-caution/25">
                  Evidence has changed since this narrative was generated.
                </p>
              )}
              <p className="whitespace-pre-wrap text-sm leading-6 text-fg">{narrative.narrative}</p>
              {citations.length > 0 && (
                <p className="mt-4 flex flex-wrap gap-1.5 text-xs">
                  {citations.map((citation, i) => (
                    <a
                      key={`${citation.detectionId}-${i}`}
                      href={`#detection-${citation.detectionId}`}
                      title={citation.claim}
                      className="rounded-md bg-accent/10 px-1.5 py-0.5 font-mono text-accent ring-1 ring-inset ring-accent/25 hover:bg-accent/20"
                    >
                      [{i + 1}]
                    </a>
                  ))}
                </p>
              )}
              <p className="mt-4 text-xs text-fg-subtle">
                {narrative.model} ({narrative.provider}) · {formatTime(narrative.generatedAt)} · may be inaccurate
              </p>
            </>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-fg-muted">No narrative generated yet.</p>
              <GenerateNarrativeButton caseId={detail.case.id} label="Generate narrative" variant="primary" />
            </div>
          )}
        </div>
      </Panel>
    </Section>
  );
}

/** The triage lines under one detection; renders nothing for an event with no hash, path, transition or domain. */
function PrevalenceLines({ triage }: { triage: CaseDetail["prevalence"][string] }) {
  const { lines, omitted } = triage;
  if (lines.length === 0) return null;
  return (
    <ul className="mt-3 space-y-1 border-t border-line pt-3 text-xs text-fg-muted" aria-label="Fleet prevalence">
      {lines.map((line) => (
        <li key={`${line.kind}-${line.key}`} title={line.key} className="break-all">
          <span className="font-mono text-fg">{line.label}</span>: {line.text}
        </li>
      ))}
      {omitted > 0 && <li className="text-fg-subtle">+{omitted} more not shown</li>}
    </ul>
  );
}
