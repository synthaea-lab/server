import Link from "next/link";
import type { PrismaClient } from "@prisma/client";
import { loadCaseDetail, type CaseDetail } from "@/lib/cases/detail";
import { loadFleetCase, type FleetCaseDetail } from "@/lib/cases/fleet-case-load";
import { describeEntity } from "@/lib/cases/fleet-case-view";
import { queueItemHref, type QueueItem } from "@/lib/cases/queue";
import { formatTime } from "@/lib/ui/time";
import { CaseStatusActions } from "@/components/CaseStatusActions";
import { HostLink } from "@/components/EntityLinks";
import { CaseStatusBadge, SeverityBadge } from "@/components/StateBadges";
import { EvidenceItem } from "@/components/cases/Evidence";
import { Badge } from "@/components/ui/Badge";

/** How many detections the preview shows; the case's page has every one. */
const PREVIEW_EVIDENCE = 3;

/** What the preview shows of the chosen row, read by the page: the case's detail, or the fleet case's. */
export type PreviewData = { kind: "case"; detail: CaseDetail | null } | { kind: "fleet_case"; fleetCase: FleetCaseDetail | null };

export async function loadPreview(db: PrismaClient, tenantId: string, item: QueueItem): Promise<PreviewData> {
  return item.kind === "case"
    ? { kind: "case", detail: await loadCaseDetail(db, tenantId, item.id) }
    : { kind: "fleet_case", fleetCase: await loadFleetCase(db, tenantId, item.id) };
}

/** The chosen queue row, read enough to decide on it: what happened, where, and the verdict buttons. */
export function CasePreview({ item, data }: { item: QueueItem; data: PreviewData }) {
  return (
    <section aria-label="Case preview" className="self-start rounded-lg border border-line bg-surface shadow-panel lg:sticky lg:top-6">
      <header className="border-b border-line p-5">
        <div className="flex flex-wrap items-center gap-2">
          <SeverityBadge severity={item.severity} />
          <CaseStatusBadge status={item.status} />
          {item.kind === "fleet_case" && <Badge tone="accent">Fleet case</Badge>}
          <span className="text-xs text-fg-subtle">opened {formatTime(item.createdAt)}</span>
        </div>
        <h2 className="mt-3 text-lg font-semibold tracking-tight text-fg">{item.title}</h2>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <Link href={queueItemHref(item)} className="text-sm font-medium text-accent hover:underline">
            Open the case →
          </Link>
          <CaseStatusActions kind={item.kind} id={item.id} status={item.status} />
        </div>
      </header>
      <div className="p-5">
        {data.kind === "case" ? data.detail && <HostCaseBody detail={data.detail} item={item} /> : data.fleetCase && <FleetCaseBody fleetCase={data.fleetCase} />}
      </div>
    </section>
  );
}

function HostCaseBody({ detail, item }: { detail: CaseDetail; item: QueueItem }) {
  const host = item.hosts.first;
  return (
    <div className="space-y-5">
      {host && (
        <p className="text-xs text-fg-subtle">
          Host <HostLink id={host.id} hostname={host.hostname} />
        </p>
      )}
      {detail.narrative ? (
        <div>
          <p className="text-2xs font-medium uppercase tracking-wider text-fg-subtle">AI narrative</p>
          <p className="mt-2 line-clamp-6 whitespace-pre-wrap text-sm leading-6 text-fg">{detail.narrative.narrative}</p>
        </div>
      ) : (
        detail.case.description && <p className="text-sm leading-6 text-fg-muted">{detail.case.description}</p>
      )}
      <div>
        <p className="text-2xs font-medium uppercase tracking-wider text-fg-subtle">
          Latest evidence · {detail.detections.length} detection{detail.detections.length === 1 ? "" : "s"}
        </p>
        <ol className="mt-3 space-y-3 border-l border-line pl-6">
          {detail.detections.slice(0, PREVIEW_EVIDENCE).map((detection) => (
            <EvidenceItem key={detection.id} detection={detection} hostname={host?.hostname} />
          ))}
        </ol>
      </div>
    </div>
  );
}

function FleetCaseBody({ fleetCase }: { fleetCase: FleetCaseDetail }) {
  return (
    <dl className="space-y-4 text-sm">
      <div>
        <dt className="text-2xs font-medium uppercase tracking-wider text-fg-subtle">Joined on</dt>
        {fleetCase.entities.map((entity) => (
          <dd key={`${entity.kind}:${entity.key}`} className="mt-1.5 break-all font-mono text-xs text-fg" title={describeEntity(entity).title}>
            {entity.kind === "sha256" ? "file " : entity.kind === "identity" ? "account " : `${entity.kind} `}
            {entity.key}
          </dd>
        ))}
      </div>
      <div>
        <dt className="text-2xs font-medium uppercase tracking-wider text-fg-subtle">Hosts ({fleetCase.agentCount})</dt>
        <dd className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
          {fleetCase.agents.map((agent) => (
            <HostLink key={agent.id} id={agent.id} hostname={agent.hostname} />
          ))}
        </dd>
      </div>
      <div>
        <dt className="text-2xs font-medium uppercase tracking-wider text-fg-subtle">Spread</dt>
        <dd className="mt-1.5 text-fg-muted">
          {fleetCase.detections.length} detections between {formatTime(fleetCase.firstAt)} and {formatTime(fleetCase.lastAt)}
        </dd>
      </div>
    </dl>
  );
}
