import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { db } from "@/lib/db";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { loadFleet } from "@/lib/fleet/fleet";
import { loadFleetPosture, type FleetPosture, type HostPosture } from "@/lib/fleet/posture";
import { countByStatus } from "@/lib/fleet/view";
import { queueHref } from "@/lib/cases/queue";
import { loadDetectionFeed, type FeedRow } from "@/lib/detections/feed";
import { severityTone, type Tone } from "@/lib/ui/tone";
import { formatAge, formatTime } from "@/lib/ui/time";
import { NoOrganization } from "@/components/NoOrganization";
import { HostLink } from "@/components/EntityLinks";
import { SeverityBadge } from "@/components/StateBadges";
import { FleetMap } from "@/components/home/FleetMap";
import { KillChain } from "@/components/home/KillChain";
import { LiveUpdates } from "@/components/LiveUpdates";
import { Dot } from "@/components/ui/Badge";
import { EmptyState, Footnote, Panel, Section } from "@/components/ui/Page";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Home" };

/** How many detections the home page lists; the feed has the rest. */
const LATEST_DETECTIONS = 8;

/** The fleet, and who in it is under attack: the first thing an analyst or an operator needs to know. */
export default async function HomePage() {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const now = new Date();
  const agents = await loadFleet(prisma, caller.tenantId, now);
  const [posture, latest] = await Promise.all([
    loadFleetPosture(prisma, caller.tenantId, agents),
    loadDetectionFeed(db, caller.tenantId, { severity: null, ungrouped: false, after: null }, LATEST_DETECTIONS),
  ]);

  return (
    <div>
      <Headline posture={posture} />
      <UnderAttack hosts={posture.underAttack} now={now} />
      <Section title="Fleet" description="Every host. Filled tiles are under attack, in their threat's color; a colored dot alone is a host that is not reporting well.">
        {posture.hosts.length === 0 ? (
          <EmptyState title="No agents enrolled yet">An agent appears here after it enrolls and sends its first heartbeat.</EmptyState>
        ) : (
          <FleetMap hosts={posture.hosts} now={now} />
        )}
        {posture.truncated && <Footnote>The posture reads the newest open-case detections only; open the queue for every case.</Footnote>}
      </Section>
      <LatestDetections rows={latest.rows} now={now} />
    </div>
  );
}

/** One sentence and four numbers: how many hosts are under attack, not reporting, and fine. */
function Headline({ posture }: { posture: FleetPosture }) {
  const total = posture.hosts.length;
  const attacked = posture.underAttack.length;
  const counts = countByStatus(posture.hosts.map((h) => h.agent));
  const quiet = posture.hosts.filter((h) => !h.threat && h.agent.status === "healthy").length;
  return (
    <header className="mb-10">
      <div className="flex items-center justify-between gap-4">
        <p className="text-xs font-medium uppercase tracking-wider text-fg-subtle">Fleet posture</p>
        <LiveUpdates />
      </div>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-fg text-balance">
        {attacked === 0 ? (
          "No host is under attack."
        ) : (
          <>
            <span className="text-danger">
              {attacked} host{attacked === 1 ? " is" : "s are"} under attack
            </span>{" "}
            of {total}.
          </>
        )}
      </h1>
      <dl className="mt-5 flex flex-wrap gap-x-8 gap-y-3 text-sm">
        <Figure tone="danger" label="Under attack" value={attacked} href="/console/cases" />
        <Figure tone="warning" label="Not reporting well" value={counts.silent + counts.degraded} href="/console/hosts" />
        <Figure tone="neutral" label="No health data" value={counts.no_beacon} href="/console/hosts" />
        <Figure tone="success" label="Healthy and quiet" value={quiet} href="/console/hosts" />
      </dl>
    </header>
  );
}

function Figure({ tone, label, value, href }: { tone: Tone; label: string; value: number; href: string }) {
  return (
    <Link href={href} className="group flex items-center gap-2">
      <Dot tone={tone} />
      <dt className="text-fg-muted group-hover:text-fg">{label}</dt>
      <dd className="font-semibold tabular-nums text-fg">{value}</dd>
    </Link>
  );
}

/** The hosts with an open case, worst first: how bad, how far the attack got, and where to start. */
function UnderAttack({ hosts, now }: { hosts: HostPosture[]; now: Date }) {
  if (hosts.length === 0) return null;
  return (
    <Section title="Under attack" description="Hosts with an open case, worst first. The bar is how far through the ATT&CK stages the detections reached.">
      <Panel className="divide-y divide-line">
        {hosts.map((host) => (
          <div key={host.agent.id} className="grid grid-cols-[minmax(0,1.2fr)_auto_minmax(0,2fr)_auto_auto] items-center gap-4 px-4 py-3">
            <HostLink id={host.agent.id} hostname={host.agent.hostname} />
            {host.threat && <SeverityBadge severity={host.threat} />}
            <KillChain reached={host.tactics} tone={severityTone(host.threat ?? "")} />
            <span className="whitespace-nowrap text-xs text-fg-subtle" title={host.lastActivity ? formatTime(host.lastActivity) : undefined}>
              {host.openCases} case{host.openCases === 1 ? "" : "s"} · {host.lastActivity ? formatAge(host.lastActivity, now) : "–"}
            </span>
            {host.latestCaseId ? (
              <Link href={queueHref("open", { kind: "case", id: host.latestCaseId })} className="whitespace-nowrap text-xs font-medium text-accent hover:underline">
                Triage →
              </Link>
            ) : (
              <span />
            )}
          </div>
        ))}
      </Panel>
    </Section>
  );
}

/** A detection younger than this is marked as just in, so a live page shows what arrived. */
const FRESH_MS = 2 * 60 * 1000;

function LatestDetections({ rows, now }: { rows: FeedRow[]; now: Date }) {
  return (
    <Section title="Latest detections" aside={<Link href="/console/detections" className="text-xs font-medium text-accent hover:underline">All detections →</Link>}>
      {rows.length === 0 ? (
        <EmptyState title="No detection yet">Detections appear here as the agents upload them.</EmptyState>
      ) : (
        <Panel className="divide-y divide-line">
          {rows.map((row) => (
            <div key={row.id} className={`flex items-center gap-4 px-4 py-2.5 text-sm ${now.getTime() - row.timestamp.getTime() < FRESH_MS ? "bg-accent/[0.07]" : ""}`}>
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
