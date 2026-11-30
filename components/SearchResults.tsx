import Link from "next/link";
import type { CaseRow, DetectionRow, SearchPage } from "@/lib/hunt/search";
import { formatTime } from "@/lib/ui/time";
import { CaseStatusBadge, SeverityBadge } from "@/components/StateBadges";
import { LinkButton } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/Page";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";
import { HostLink } from "@/components/EntityLinks";

/**
 * The rows of one page of a search (#61). Plain server markup: every string is rendered as text,
 * so what an analyst or an attacker put in a case title or a rule title cannot become markup.
 */
function DetectionRows({ rows }: { rows: DetectionRow[] }) {
  return (
    <>
      <THead>
        <Th>Time</Th>
        <Th>Technique</Th>
        <Th>Severity</Th>
        <Th>Detection</Th>
        <Th>Host</Th>
        <Th>Case</Th>
      </THead>
      <TBody>
        {rows.map((row) => (
          <Tr key={row.id}>
            <Td className="whitespace-nowrap text-xs">{formatTime(new Date(row.timestamp))}</Td>
            <Td mono className="text-fg">{row.technique}</Td>
            <Td>
              <SeverityBadge severity={row.severity} />
            </Td>
            <Td>{row.title ?? "–"}</Td>
            <Td>
              <HostLink id={row.agentId} />
            </Td>
            <Td>
              {row.caseId ? (
                <Link href={`/console/cases/${row.caseId}`} className="text-accent hover:underline">
                  {row.caseTitle ?? "case"}
                </Link>
              ) : (
                <span className="text-fg-subtle">not grouped</span>
              )}
            </Td>
          </Tr>
        ))}
      </TBody>
    </>
  );
}

function CaseRows({ rows }: { rows: CaseRow[] }) {
  return (
    <>
      <THead>
        <Th>Opened</Th>
        <Th>Case</Th>
        <Th>Severity</Th>
        <Th>Status</Th>
        <Th align="right">Detections</Th>
      </THead>
      <TBody>
        {rows.map((row) => (
          <Tr key={row.id}>
            <Td className="whitespace-nowrap text-xs">{formatTime(new Date(row.createdAt))}</Td>
            <Td>
              <Link href={`/console/cases/${row.id}`} className="font-medium text-fg hover:text-accent">
                {row.title}
              </Link>
            </Td>
            <Td>
              <SeverityBadge severity={row.severity} />
            </Td>
            <Td>
              <CaseStatusBadge status={row.status} />
            </Td>
            <Td numeric>{row.detectionCount}</Td>
          </Tr>
        ))}
      </TBody>
    </>
  );
}

export function SearchResults({ page, olderHref }: { page: SearchPage; olderHref: string | null }) {
  const noun = page.source === "cases" ? "case" : "detection";
  return (
    <div>
      {page.total !== null && (
        <p className="mb-3 text-sm text-fg-muted">
          <span className="font-medium tabular-nums text-fg">{page.total}</span> {noun}
          {page.total === 1 ? "" : "s"} match
          {page.total === 1 ? "es" : ""}.
        </p>
      )}
      {page.rows.length === 0 ? (
        <EmptyState title="Nothing matches">Widen the window, or remove a filter.</EmptyState>
      ) : (
        <Table label="Search results">{page.source === "cases" ? <CaseRows rows={page.rows} /> : <DetectionRows rows={page.rows} />}</Table>
      )}
      {olderHref && (
        <div className="mt-4 flex justify-end">
          <LinkButton href={olderHref} size="sm">
            Older →
          </LinkButton>
        </div>
      )}
    </div>
  );
}
