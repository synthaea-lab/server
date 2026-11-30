import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { agents as agentsTable } from "@/lib/db/schema";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { loadCaseDetail, type CaseDetail } from "@/lib/cases/detail";
import { caseEntities, type CaseEntities } from "@/lib/cases/case-entities";
import { formatAge, formatTime } from "@/lib/ui/time";
import { NoOrganization } from "@/components/NoOrganization";
import { CaseStatusActions } from "@/components/CaseStatusActions";
import { LiveUpdates } from "@/components/LiveUpdates";
import { GenerateNarrativeButton } from "@/components/GenerateNarrativeButton";
import { HostLink } from "@/components/EntityLinks";
import { CaseStatusBadge, SeverityBadge } from "@/components/StateBadges";
import { EvidenceItem } from "@/components/cases/Evidence";
import { Badge } from "@/components/ui/Badge";
import { PageHeader, Panel, Section } from "@/components/ui/Page";
import { AttackFlow } from "@/components/story/AttackFlow";
import { ProcessTree } from "@/components/story/ProcessTree";
import { Timeline } from "@/components/story/Timeline";
import { processForest } from "@/lib/cases/story";
import { detectionTitle } from "@/lib/detections/view";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Case" };

/**
 * A case as an investigation: what happened (the narrative, cited), the evidence in order with the
 * process behind each detection, what it involves beside it, and the verdict in the header.
 */
export default async function CaseDetailPage({ params }: { params: { id: string } }) {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const detail = await loadCaseDetail(db, caller.tenantId, params.id);
  if (!detail) notFound();

  const entities = caseEntities(detail.detections);
  const agents = await db
    .select({ id: agentsTable.id, hostname: agentsTable.hostname })
    .from(agentsTable)
    .where(and(eq(agentsTable.tenantId, caller.tenantId), inArray(agentsTable.id, entities.hostIds)));
  const hostname = new Map(agents.map((agent) => [agent.id, agent.hostname]));

  return (
    <div>
      <CaseHeader detail={detail} />
      <StorySections detail={detail} hostname={(id) => hostname.get(id) ?? id.slice(0, 8)} />
      <div className="mt-10 grid gap-10 xl:grid-cols-[minmax(0,1fr)_300px] xl:gap-8">
        <div className="min-w-0">
          <NarrativePanel detail={detail} />
          <Section title={`Evidence (${detail.detections.length})`} description="Newest first, with the process behind each detection and how rare what it touched is across the fleet.">
            <ol className="relative space-y-3 border-l border-line pl-6">
              {detail.detections.map((detection) => (
                <EvidenceItem key={detection.id} detection={detection} prevalence={detail.prevalence[detection.id]} hostname={hostname.get(detection.agentId)} />
              ))}
            </ol>
          </Section>
        </div>
        <InvolvedRail entities={entities} hostname={hostname} detail={detail} />
      </div>
    </div>
  );
}

/** How it happened: the attack's stages, the processes behind it, and when each step fired. */
function StorySections({ detail, hostname }: { detail: CaseDetail; hostname: (id: string) => string }) {
  const steps = detail.detections.map((d) => ({ id: d.id, technique: d.technique, severity: d.severity, title: detectionTitle(d.meta), timestamp: d.timestamp }));
  const chronological = [...steps].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
  return (
    <>
      <Section title="Attack stages">
        <AttackFlow steps={chronological} />
      </Section>
      <Section title="Process tree" description="Which program started which, and where each detection fired. Hover a box for its command line.">
        <ProcessTree roots={processForest(detail.detections)} hostname={hostname} />
      </Section>
      <Section title="Timeline">
        <Timeline points={chronological.map((step, i) => ({ id: step.id, at: step.timestamp, label: step.technique, severity: step.severity, lane: detail.detections.find((d) => d.id === step.id)?.agentId ?? String(i) }))} laneLabel={hostname} />
      </Section>
    </>
  );
}

function CaseHeader({ detail }: { detail: CaseDetail }) {
  const { case: case_ } = detail;
  return (
    <PageHeader
      back={{ href: "/console/cases", label: "Cases" }}
      title={case_.title}
      meta={
        <>
          <SeverityBadge severity={case_.severity} />
          <CaseStatusBadge status={case_.status} />
          <span className="text-xs text-fg-subtle">
            Opened <span title={formatTime(case_.createdAt)}>{formatAge(case_.createdAt, new Date())}</span> · updated {formatTime(case_.updatedAt)}
          </span>
        </>
      }
      description={case_.description}
      actions={
        <div className="flex flex-col items-end gap-3">
          <CaseStatusActions kind="case" id={case_.id} status={case_.status} />
          <LiveUpdates />
        </div>
      }
    />
  );
}

/** The side column: the hosts, accounts, files and techniques the case involves, and its span. */
function InvolvedRail({ entities, hostname, detail }: { entities: CaseEntities; hostname: Map<string, string | null>; detail: CaseDetail }) {
  const times = detail.detections.map((d) => d.timestamp.getTime());
  return (
    <aside className="space-y-6 xl:sticky xl:top-6 xl:self-start">
      <RailBlock title={`Hosts (${entities.hostIds.length})`}>
        {entities.hostIds.map((id) => (
          <HostLink key={id} id={id} hostname={hostname.get(id)} />
        ))}
      </RailBlock>
      {entities.users.length > 0 && (
        <RailBlock title="Accounts">
          {entities.users.map((user) => (
            <span key={user} className="break-all font-mono text-xs text-fg">
              {user}
            </span>
          ))}
        </RailBlock>
      )}
      {entities.files.length > 0 && (
        <RailBlock title="Files">
          {entities.files.map((file) => (
            <span key={file.sha256} className="min-w-0" title={file.sha256}>
              <span className="block truncate font-mono text-xs text-fg">{file.image?.split(/[\\/]/).pop() ?? "file"}</span>
              <span className="block truncate font-mono text-2xs text-fg-subtle">{file.sha256}</span>
            </span>
          ))}
        </RailBlock>
      )}
      <RailBlock title="Techniques">
        <span className="flex flex-wrap gap-1.5">
          {entities.techniques.map((technique) => (
            <a key={technique} href={`https://attack.mitre.org/techniques/${technique.replace(".", "/")}/`} target="_blank" rel="noreferrer">
              <Badge>
                <span className="font-mono">{technique}</span>
              </Badge>
            </a>
          ))}
        </span>
      </RailBlock>
      {times.length > 0 && (
        <RailBlock title="Span">
          <span className="text-xs text-fg-muted">
            {formatTime(new Date(Math.min(...times)))}
            <br />
            to {formatTime(new Date(Math.max(...times)))}
          </span>
        </RailBlock>
      )}
    </aside>
  );
}

function RailBlock({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-2 text-2xs font-medium uppercase tracking-wider text-fg-subtle">{title}</p>
      <div className="flex flex-col gap-1.5">{children}</div>
    </div>
  );
}

/** The assisted summary of the case, its model and its citations, or the button to draft one. */
function NarrativePanel({ detail }: { detail: CaseDetail }) {
  const { narrative } = detail;
  const citations = narrative?.citations ?? [];
  return (
    <section aria-label="Narrative">
      <Panel className="overflow-hidden">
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
    </section>
  );
}
