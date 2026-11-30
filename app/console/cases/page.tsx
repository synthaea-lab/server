import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { CASE_VIEWS, caseView, countByView } from "@/lib/cases/case-views";
import { formatAge, formatTime } from "@/lib/ui/time";
import { NoOrganization } from "@/components/NoOrganization";
import { CaseTabs } from "@/components/CaseTabs";
import { CaseStatusBadge, SeverityBadge } from "@/components/StateBadges";
import { EmptyState, Footnote, PageHeader } from "@/components/ui/Page";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";

// Read per request: the session needs a database, which does not exist at build time.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Cases" };

/** The most cases one view lists, newest first. */
const LIST_LIMIT = 100;

export default async function CasesPage({ searchParams = {} }: { searchParams?: { view?: string | string[] } } = {}) {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const { tenantId } = caller;
  const view = caseView(searchParams.view);
  const now = new Date();

  const [cases, byStatus] = await Promise.all([
    prisma.case.findMany({
      where: { tenantId, ...(view.statuses && { status: { in: [...view.statuses] } }) },
      orderBy: { createdAt: "desc" },
      take: LIST_LIMIT,
      include: { _count: { select: { detections: true } } },
    }),
    prisma.case.groupBy({ by: ["status"], where: { tenantId }, _count: { _all: true } }),
  ]);
  const counts = countByView(Object.fromEntries(byStatus.map((row) => [row.status, row._count._all])));

  return (
    <div>
      <PageHeader title="Cases" description="A host's detections, grouped into one incident to investigate. Detections of several hosts that share a file or an account are joined in fleet cases." />
      <CaseTabs current="/console/cases" />
      <nav aria-label="Case status" className="mb-4 flex gap-1.5">
        {CASE_VIEWS.map((option) => (
          <Link
            key={option.key}
            href={option.key === "open" ? "/console/cases" : `/console/cases?view=${option.key}`}
            aria-current={option.key === view.key ? "page" : undefined}
            className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset transition-colors ${
              option.key === view.key ? "bg-fg text-canvas ring-fg" : "text-fg-muted ring-line-strong hover:text-fg"
            }`}
          >
            {option.label} <span className="ml-1 tabular-nums opacity-70">{counts[option.key]}</span>
          </Link>
        ))}
      </nav>

      {cases.length === 0 ? (
        <EmptyState title={view.key === "open" ? "No open case" : "No cases yet"}>
          Cases appear here when the agents&apos; detections on a host are grouped.
        </EmptyState>
      ) : (
        <Table label="Cases">
          <THead>
            <Th>Severity</Th>
            <Th>Case</Th>
            <Th>Status</Th>
            <Th align="right">Detections</Th>
            <Th align="right">Opened</Th>
            <Th align="right">Updated</Th>
          </THead>
          <TBody>
            {cases.map((case_) => (
              <Tr key={case_.id}>
                <Td>
                  <SeverityBadge severity={case_.severity} />
                </Td>
                <Td className="max-w-xl">
                  <Link href={`/console/cases/${case_.id}`} className="font-medium text-fg hover:text-accent">
                    {case_.title}
                  </Link>
                  {case_.description && <p className="mt-0.5 line-clamp-1 text-xs text-fg-subtle">{case_.description}</p>}
                </Td>
                <Td>
                  <CaseStatusBadge status={case_.status} />
                </Td>
                <Td numeric>{case_._count.detections}</Td>
                <Td className="whitespace-nowrap text-right text-xs" title={formatTime(case_.createdAt)}>
                  {formatAge(case_.createdAt, now)}
                </Td>
                <Td className="whitespace-nowrap text-right text-xs" title={formatTime(case_.updatedAt)}>
                  {formatAge(case_.updatedAt, now)}
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      )}
      {cases.length === LIST_LIMIT && <Footnote>Only the {LIST_LIMIT} newest cases of this view are listed.</Footnote>}
    </div>
  );
}
