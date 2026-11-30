import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { FLEET_CASE_LIST_LIMIT, listFleetCases } from "@/lib/cases/fleet-case-load";
import { describeEntity } from "@/lib/cases/fleet-case-view";
import { formatAge, formatTime } from "@/lib/ui/time";
import { NoOrganization } from "@/components/NoOrganization";
import { CaseTabs } from "@/components/CaseTabs";
import { CaseStatusBadge, SeverityBadge } from "@/components/StateBadges";
import { Badge } from "@/components/ui/Badge";
import { EmptyState, Footnote, PageHeader } from "@/components/ui/Page";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Fleet cases" };

export default async function FleetCasesPage() {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const { tenantId } = caller;

  const { cases, truncated } = await listFleetCases(prisma, tenantId);
  const now = new Date();

  return (
    <div>
      <PageHeader title="Cases" description="A host's detections, grouped into one incident to investigate. Detections of several hosts that share a file or an account are joined in fleet cases." />
      <CaseTabs current="/console/fleet-cases" />

      {cases.length === 0 ? (
        <EmptyState title="No fleet cases yet">
          One appears when detections of two hosts carry the same executed file or the same account.
        </EmptyState>
      ) : (
        <Table label="Fleet cases">
          <THead>
            <Th>Fleet case</Th>
            <Th>Severity</Th>
            <Th>Status</Th>
            <Th>Joined on</Th>
            <Th align="right">Hosts</Th>
            <Th align="right">Detections</Th>
            <Th align="right">First</Th>
            <Th align="right">Last</Th>
          </THead>
          <TBody>
            {cases.map((c) => (
              <Tr key={c.id}>
                <Td mono>
                  <Link href={`/console/fleet-cases/${c.id}`} className="text-fg hover:text-accent">
                    {c.id.slice(0, 8)}
                  </Link>
                </Td>
                <Td>
                  <SeverityBadge severity={c.severity} />
                </Td>
                <Td>
                  <CaseStatusBadge status={c.status} />
                </Td>
                <Td>
                  <span className="flex flex-wrap gap-1.5">
                    {c.entities.map((e) => {
                      const d = describeEntity(e);
                      return (
                        <span key={`${e.kind}:${e.key}`} title={d.title}>
                          <Badge>
                            <span className="font-mono">{d.label}</span>
                          </Badge>
                        </span>
                      );
                    })}
                  </span>
                </Td>
                <Td numeric>{c.agentCount}</Td>
                <Td numeric>{c.detectionCount}</Td>
                <Td className="whitespace-nowrap text-right text-xs" title={formatTime(c.firstAt)}>
                  {formatAge(c.firstAt, now)}
                </Td>
                <Td className="whitespace-nowrap text-right text-xs" title={formatTime(c.lastAt)}>
                  {formatAge(c.lastAt, now)}
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      )}
      {truncated && <Footnote>Only the {FLEET_CASE_LIST_LIMIT} most recent fleet cases are listed.</Footnote>}
    </div>
  );
}
