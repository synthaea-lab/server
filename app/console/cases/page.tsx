import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { CASE_VIEWS, caseView, type CaseView } from "@/lib/cases/case-views";
import { loadQueue, QUEUE_LIMIT, queueHref, type Queue, type QueueItem } from "@/lib/cases/queue";
import { severityTone } from "@/lib/ui/tone";
import { formatAge, formatTime } from "@/lib/ui/time";
import { NoOrganization } from "@/components/NoOrganization";
import { CasePreview, loadPreview } from "@/components/cases/CasePreview";
import { CaseStatusBadge } from "@/components/StateBadges";
import { Badge, Dot } from "@/components/ui/Badge";
import { EmptyState, Footnote, PageHeader } from "@/components/ui/Page";
import { LiveUpdates } from "@/components/LiveUpdates";

// Read per request: the session needs a database, which does not exist at build time.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Cases" };

type Params = { view?: string | string[]; case?: string | string[]; fleet?: string | string[] };

/**
 * The triage queue: every case, host and fleet, most severe first, with the chosen one previewed
 * beside the list so an analyst reads, decides and moves on without leaving it. A row is a link
 * (`?case=` / `?fleet=`), so a chosen case can be shared.
 */
export default async function CasesPage({ searchParams }: { searchParams: Params }) {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const view = caseView(searchParams.view);
  const queue = await loadQueue(prisma, caller.tenantId, view);
  const selected = chosen(queue.items, searchParams) ?? queue.items[0] ?? null;
  const preview = selected && (await loadPreview(prisma, caller.tenantId, selected));

  return (
    <div>
      <PageHeader
        actions={<LiveUpdates />} title="Cases" description="A host's detections grouped into one incident, and detections of several hosts joined on a file or an account they share. Most severe first." />
      <ViewChips view={view} queue={queue} />
      {!selected || !preview ? (
        <EmptyState title={view.key === "open" ? "No open case" : "No case in this view"}>Cases appear here when the agents&apos; detections on a host are grouped.</EmptyState>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <QueueList items={queue.items} view={view} selected={selected} now={new Date()} />
          <CasePreview item={selected} data={preview} />
        </div>
      )}
      {queue.truncated && <Footnote>Only the {QUEUE_LIMIT} newest cases of each kind are read for this view.</Footnote>}
    </div>
  );
}

function single(param: string | string[] | undefined): string | undefined {
  return typeof param === "string" ? param : undefined;
}

/** The row the query string names, when it is in this view. */
function chosen(items: QueueItem[], params: Params): QueueItem | undefined {
  const wanted = { case: single(params.case), fleet_case: single(params.fleet) };
  return items.find((item) => item.id === wanted[item.kind]);
}

function ViewChips({ view, queue }: { view: CaseView; queue: Queue }) {
  return (
    <nav aria-label="Case status" className="mb-4 flex gap-1.5">
      {CASE_VIEWS.map((option) => (
        <Link
          key={option.key}
          href={queueHref(option.key, null)}
          aria-current={option.key === view.key ? "page" : undefined}
          className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset transition-colors ${
            option.key === view.key ? "bg-fg text-canvas ring-fg" : "text-fg-muted ring-line-strong hover:text-fg"
          }`}
        >
          {option.label} <span className="ml-1 tabular-nums opacity-70">{queue.counts[option.key]}</span>
        </Link>
      ))}
    </nav>
  );
}

function QueueList({ items, view, selected, now }: { items: QueueItem[]; view: CaseView; selected: QueueItem; now: Date }) {
  return (
    <ol aria-label="Case queue" className="divide-y divide-line self-start overflow-hidden rounded-lg border border-line bg-surface shadow-panel">
      {items.map((item) => (
        <li key={`${item.kind}-${item.id}`}>
          <QueueRow item={item} view={view} active={selected.kind === item.kind && selected.id === item.id} now={now} />
        </li>
      ))}
    </ol>
  );
}

function QueueRow({ item, view, active, now }: { item: QueueItem; view: CaseView; active: boolean; now: Date }) {
  return (
    <Link
      href={queueHref(view.key, item)}
      scroll={false}
      aria-current={active ? "true" : undefined}
      className={`relative flex items-start gap-3 px-4 py-3 transition-colors ${active ? "bg-raised" : "hover:bg-raised/50"}`}
    >
      {active && <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-accent" />}
      <span className="mt-1.5">
        <Dot tone={severityTone(item.severity)} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-fg">{item.title}</span>
        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-subtle">
          <span>{item.severity}</span>
          <span aria-hidden>·</span>
          {item.kind === "fleet_case" ? <Badge tone="accent">Fleet · {item.hosts.count} hosts</Badge> : <span className="font-mono">{item.hosts.first?.hostname ?? "host"}</span>}
          <span aria-hidden>·</span>
          <span>
            {item.detections} detection{item.detections === 1 ? "" : "s"}
          </span>
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1.5">
        <CaseStatusBadge status={item.status} />
        <span className="text-2xs text-fg-subtle" title={formatTime(item.createdAt)}>
          {formatAge(item.createdAt, now)}
        </span>
      </span>
    </Link>
  );
}
