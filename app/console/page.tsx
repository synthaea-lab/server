import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { loadOverview, type Overview } from "@/lib/console/overview";
import { queueHref } from "@/lib/cases/queue";
import { FLEET_STATUS_LABEL, FLEET_STATUS_ORDER, FLEET_STATUS_TONE } from "@/lib/fleet/view";
import { ROLLOUT_LABEL, ROLLOUT_TONE } from "@/lib/content/ring-view";
import { SEVERITY_ORDER, severityTone } from "@/lib/ui/tone";
import { formatAge, formatTime } from "@/lib/ui/time";
import { NoOrganization } from "@/components/NoOrganization";
import { CaseStatusBadge, HostStatusBadge, SeverityBadge } from "@/components/StateBadges";
import { Badge, Dot } from "@/components/ui/Badge";
import { EmptyState, PageHeader, Panel, Section } from "@/components/ui/Page";
import { Stat } from "@/components/ui/Stat";
import { loadDetectionFeed, type FeedRow } from "@/lib/detections/feed";
import { HostLink } from "@/components/EntityLinks";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Home" };

/** How many detections the home page lists; the feed has the rest. */
const LATEST_DETECTIONS = 8;

export default async function HomePage() {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const now = new Date();
  const [overview, latest] = await Promise.all([
    loadOverview(prisma, caller.tenantId, now),
    loadDetectionFeed(prisma, caller.tenantId, { severity: null, ungrouped: false, after: null }, LATEST_DETECTIONS),
  ]);

  return (
    <div>
      <PageHeader title="Home" description="What needs a person now: the cases nobody has closed, the hosts that stopped reporting well, and the latest detections." />
      <Stats overview={overview} />
      <div className="mt-10 grid gap-10 lg:grid-cols-[3fr_2fr] lg:gap-8">
        <TriageList overview={overview} now={now} />
        <AttentionList overview={overview} now={now} />
      </div>
      <LatestDetections rows={latest.rows} />
      <RingStrip overview={overview} />
    </div>
  );
}

function Stats({ overview }: { overview: Overview }) {
  const bySeverity = SEVERITY_ORDER.filter((s) => overview.unsettledBySeverity[s])
    .map((s) => `${overview.unsettledBySeverity[s]} ${s}`)
    .join(" · ");
  const worst = SEVERITY_ORDER.find((s) => overview.unsettledBySeverity[s]);
  const { silent, degraded } = overview.hostsByStatus;
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <Stat
        label="Open cases"
        value={overview.unsettledCases}
        tone={worst ? severityTone(worst) : "success"}
        detail={bySeverity || "Nothing waiting"}
        href="/console/cases"
      />
      <Stat label="Detections, last 24 h" value={overview.recentDetections} detail="Across every host" href="/console/hunts/search?source=detections&hours=24" />
      <Stat
        label="Hosts"
        value={overview.hosts}
        tone={silent ? "danger" : degraded ? "warning" : overview.hosts ? "success" : undefined}
        detail={overview.hosts ? `${overview.hostsByStatus.healthy} healthy` : "No agent enrolled yet"}
        href="/console/hosts"
      />
      <Stat
        label="Need attention"
        value={silent + degraded}
        tone={silent + degraded ? "warning" : "success"}
        detail={`${silent} silent · ${degraded} degraded`}
        href="/console/hosts"
      />
    </div>
  );
}

function TriageList({ overview, now }: { overview: Overview; now: Date }) {
  return (
    <Section
      title="Cases to triage"
      description="Open and investigating, most severe first."
      aside={<Link href="/console/cases" className="text-xs font-medium text-accent hover:underline">All cases →</Link>}
    >
      {overview.triage.length === 0 ? (
        <EmptyState title="No open case">A case opens when the agents&apos; detections on a host are grouped.</EmptyState>
      ) : (
        <Panel className="divide-y divide-line">
          {overview.triage.map((item) => (
            <Link key={`${item.kind}-${item.id}`} href={queueHref("open", item)} className="flex items-center gap-4 px-4 py-3 transition-colors hover:bg-raised/60">
              <SeverityBadge severity={item.severity} />
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{item.title}</span>
              {item.kind === "fleet_case" && <Badge tone="accent">Fleet</Badge>}
              <CaseStatusBadge status={item.status} />
              <span className="w-20 shrink-0 text-right text-xs text-fg-subtle" title={formatTime(item.createdAt)}>
                {formatAge(item.createdAt, now)}
              </span>
            </Link>
          ))}
        </Panel>
      )}
    </Section>
  );
}

function AttentionList({ overview, now }: { overview: Overview; now: Date }) {
  return (
    <Section
      title="Hosts needing attention"
      description="Silent, or degraded by a quiet sensor or lost telemetry."
      aside={<Link href="/console/hosts" className="text-xs font-medium text-accent hover:underline">All hosts →</Link>}
    >
      {overview.attention.length === 0 ? (
        <Panel className="p-4">
          <ul className="space-y-2.5">
            {FLEET_STATUS_ORDER.map((status) => (
              <li key={status} className="flex items-center justify-between text-sm">
                <span className="flex items-center gap-2 text-fg-muted">
                  <Dot tone={FLEET_STATUS_TONE[status]} /> {FLEET_STATUS_LABEL[status]}
                </span>
                <span className="tabular-nums text-fg">{overview.hostsByStatus[status]}</span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : (
        <Panel className="divide-y divide-line">
          {overview.attention.map((agent) => (
            <div key={agent.id} className="flex items-center gap-3 px-4 py-3">
              <span className="min-w-0 flex-1 truncate">
                <HostLink id={agent.id} hostname={agent.hostname} />
              </span>
              <HostStatusBadge status={agent.status} />
              <span className="w-20 shrink-0 text-right text-xs text-fg-subtle" title={formatTime(new Date(agent.lastSeen))}>
                {formatAge(new Date(agent.lastSeen), now)}
              </span>
            </div>
          ))}
        </Panel>
      )}
    </Section>
  );
}

function RingStrip({ overview }: { overview: Overview }) {
  return (
    <Section
      title="Content rollout"
      description="The rule and model content each ring is offered."
      aside={<Link href="/console/content" className="text-xs font-medium text-accent hover:underline">Content →</Link>}
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {overview.rings.map((ring) => (
          <Panel key={ring.ring} className="flex items-center justify-between px-4 py-3">
            <div>
              <p className="font-mono text-xs text-fg">{ring.ring}</p>
              <p className="mt-1 text-xs text-fg-subtle">
                {ring.servedVersion === null ? "nothing offered" : `v${ring.servedVersion}`} · {ring.agents} host{ring.agents === 1 ? "" : "s"}
              </p>
            </div>
            <Badge tone={ROLLOUT_TONE[ring.rollout]} dot>
              {ROLLOUT_LABEL[ring.rollout]}
            </Badge>
          </Panel>
        ))}
      </div>
    </Section>
  );
}

function LatestDetections({ rows }: { rows: FeedRow[] }) {
  return (
    <Section
      title="Latest detections"
      aside={<Link href="/console/detections" className="text-xs font-medium text-accent hover:underline">All detections →</Link>}
    >
      {rows.length === 0 ? (
        <EmptyState title="No detection yet">Detections appear here as the agents upload them.</EmptyState>
      ) : (
        <Panel className="divide-y divide-line">
          {rows.map((row) => (
            <div key={row.id} className="flex items-center gap-4 px-4 py-2.5 text-sm">
              <span className="w-36 shrink-0 text-xs text-fg-subtle">{formatTime(row.timestamp)}</span>
              <SeverityBadge severity={row.severity} />
              <span className="min-w-0 flex-1 truncate text-fg">{row.title ?? row.technique}</span>
              <span className="hidden font-mono text-xs text-fg-subtle sm:block">{row.technique}</span>
              <span className="w-28 shrink-0 truncate text-right">
                <HostLink id={row.agentId} hostname={row.hostname} />
              </span>
            </div>
          ))}
        </Panel>
      )}
    </Section>
  );
}
