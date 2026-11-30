import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { feedFilter, feedHref, loadDetectionFeed, type FeedFilter, type FeedRow } from "@/lib/detections/feed";
import { SEVERITY_ORDER } from "@/lib/ui/tone";
import { formatTime } from "@/lib/ui/time";
import { NoOrganization } from "@/components/NoOrganization";
import { HostLink } from "@/components/EntityLinks";
import { SeverityBadge } from "@/components/StateBadges";
import { LinkButton } from "@/components/ui/Button";
import { EmptyState, PageHeader } from "@/components/ui/Page";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";
import { LiveUpdates } from "@/components/LiveUpdates";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Detections" };

type Params = { severity?: string | string[]; ungrouped?: string | string[]; after?: string | string[] };

export default async function DetectionsPage({ searchParams }: { searchParams: Params }) {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const filter = feedFilter(searchParams);
  const page = await loadDetectionFeed(prisma, caller.tenantId, filter);

  return (
    <div>
      <PageHeader
        actions={<LiveUpdates />}
        title="Detections"
        description="Every detection the agents raised, newest first. A case groups a host's detections; the ungrouped ones are evidence no case holds yet."
      />
      <FilterBar filter={filter} />
      {page.rows.length === 0 ? (
        <EmptyState title="No detection matches">Detections appear here as the agents upload them.</EmptyState>
      ) : (
        <FeedTable rows={page.rows} />
      )}
      <div className="mt-4 flex justify-end gap-2">
        {filter.after && (
          <LinkButton href={feedHref({ ...filter, after: null })} size="sm" variant="ghost">
            Newest
          </LinkButton>
        )}
        {page.older && (
          <LinkButton href={feedHref(page.older)} size="sm">
            Older →
          </LinkButton>
        )}
      </div>
    </div>
  );
}

function Chip({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset transition-colors ${
        active ? "bg-fg text-canvas ring-fg" : "text-fg-muted ring-line-strong hover:text-fg"
      }`}
    >
      {children}
    </Link>
  );
}

/** Severity and grouping filters; changing one starts the feed again at its newest page. */
function FilterBar({ filter }: { filter: FeedFilter }) {
  const first = { ...filter, after: null };
  return (
    <nav aria-label="Filter detections" className="mb-4 flex flex-wrap items-center gap-1.5">
      <Chip href={feedHref({ ...first, severity: null })} active={filter.severity === null}>
        All severities
      </Chip>
      {SEVERITY_ORDER.map((severity) => (
        <Chip key={severity} href={feedHref({ ...first, severity })} active={filter.severity === severity}>
          {severity}
        </Chip>
      ))}
      <span aria-hidden className="mx-2 h-4 w-px bg-line-strong" />
      <Chip href={feedHref({ ...first, ungrouped: !filter.ungrouped })} active={filter.ungrouped}>
        Not in a case
      </Chip>
    </nav>
  );
}

function FeedTable({ rows }: { rows: FeedRow[] }) {
  return (
    <Table label="Detections">
      <THead>
        <Th>Time</Th>
        <Th>Severity</Th>
        <Th>Technique</Th>
        <Th>Detection</Th>
        <Th>Host</Th>
        <Th>Case</Th>
      </THead>
      <TBody>
        {rows.map((row) => (
          <Tr key={row.id}>
            <Td className="whitespace-nowrap text-xs">{formatTime(row.timestamp)}</Td>
            <Td>
              <SeverityBadge severity={row.severity} />
            </Td>
            <Td mono className="text-fg">{row.technique}</Td>
            <Td className="max-w-md truncate">{row.title ?? "–"}</Td>
            <Td>
              <HostLink id={row.agentId} hostname={row.hostname} />
            </Td>
            <Td>
              {row.caseId ? (
                <Link href={`/console/cases/${row.caseId}`} className="text-accent hover:underline">
                  Open
                </Link>
              ) : (
                <span className="text-fg-subtle">not grouped</span>
              )}
            </Td>
          </Tr>
        ))}
      </TBody>
    </Table>
  );
}
