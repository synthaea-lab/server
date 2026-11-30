import type { EventRow } from "@/lib/hunt/events-search";
import { formatTime } from "@/lib/ui/time";
import { TBody, Td, Th, THead, Tr } from "@/components/ui/Table";

/**
 * The typed columns of archived events, one row each (a saved event hunt's matches and its runs'
 * samples). The rows of a `Table`: the caller gives the frame.
 */
export function EventTable({ rows }: { rows: EventRow[] }) {
  return (
    <>
      <THead>
        <Th>Time</Th>
        <Th>Type</Th>
        <Th>Host</Th>
        <Th>Process</Th>
        <Th>Path / address / query</Th>
        <Th>SHA-256</Th>
      </THead>
      <TBody>
        {rows.map((row, i) => (
          <Tr key={`${row.timestamp}-${i}`}>
            <Td className="whitespace-nowrap text-xs">{formatTime(new Date(row.timestamp))}</Td>
            <Td mono className="text-fg">{row.type}</Td>
            <Td mono>{row.agentId}</Td>
            <Td mono className="break-all">{row.imagePath ?? row.comm ?? "–"}</Td>
            <Td mono className="break-all">{row.path ?? row.daddr ?? row.query ?? "–"}</Td>
            <Td mono className="break-all">{row.sha256 ?? "–"}</Td>
          </Tr>
        ))}
      </TBody>
    </>
  );
}
