import type { FleetAgent } from "@/lib/fleet/fleet";
import type { AgentIngestHealth } from "@/lib/ingest/stats";
import type { LakeBacklog } from "@/lib/lake/backlog";
import { DEFAULT_BACKLOG_MAX_AGE_MS } from "@/lib/lake/backlog-case";
import { formatTime } from "@/lib/ui/time";
import { Callout } from "@/components/ui/Callout";
import { Section } from "@/components/ui/Page";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";

/**
 * Ingest health (#899), in its own view so that it stays apart from `fleetStatus`: a refusal rate
 * or a stale kind of data does not make a host degraded (that is an open question in the issue).
 */
export function IngestTable({ agents, ingest }: { agents: FleetAgent[]; ingest: Map<string, AgentIngestHealth> }) {
  return (
    <Section
      title="Ingest health"
      description="What the server took from each agent, by kind of data. Refused and late are counted over the current and previous hour. Shown, not alerted on, and it does not change a host's status."
      label="Ingest health"
    >
      <Table label="Ingest health">
        <THead>
          <Th>Host</Th>
          <Th>Last events batch</Th>
          <Th>Last detection</Th>
          <Th>Last beacon</Th>
          <Th title="Requests refused after the agent was identified, and entries dropped as malformed. The 5xx count is best effort: it under-counts exactly when the database is down, because the count is written to the same database.">
            Refused / skipped (1 h)
          </Th>
          <Th
            align="right"
            title="Ingest time minus event time. A reconnecting agent uploads events it spooled while offline, so a high worst case right after a reconnection is expected, not a server fault."
          >
            Ingest lag (1 h)
          </Th>
        </THead>
        <TBody>
          {agents.map((agent) => {
            const health = ingest.get(agent.id);
            return (
              <Tr key={agent.id}>
                <Td mono className="font-medium text-fg">
                  {agent.hostname ?? agent.id}
                </Td>
                <Td className="whitespace-nowrap text-xs">{when(health?.lastAccepted.events)}</Td>
                <Td className="whitespace-nowrap text-xs">{when(health?.lastAccepted.detection)}</Td>
                <Td className="whitespace-nowrap text-xs">{when(health?.lastAccepted.beacon)}</Td>
                <Td>{health ? `${health.refused4xx} 4xx, ${health.refused5xx} 5xx, ${health.skipped} skipped` : "—"}</Td>
                <Td numeric>
                  {health?.lagMaxMs == null || health.lagMeanMs == null
                    ? "—"
                    : `${seconds(health.lagMeanMs)} mean, ${seconds(health.lagMaxMs)} max`}
                </Td>
              </Tr>
            );
          })}
        </TBody>
      </Table>
    </Section>
  );
}

/**
 * Telemetry archive queue (issue #4). The oldest batch is flagged past the age at which the
 * `detect-lake-backlog` cron opens a case (`DEFAULT_BACKLOG_MAX_AGE_MS`, same `>` boundary; a
 * `LAKE_BACKLOG_MAX_AGE_MINUTES` override applies to the case, not to this flag). The queue itself
 * stays unbounded: The lake design.
 */
export function LakeBacklogPanel({ backlog }: { backlog: LakeBacklog }) {
  const stale = backlog.oldestAgeMs !== null && backlog.oldestAgeMs > DEFAULT_BACKLOG_MAX_AGE_MS;
  return (
    <Section
      title="Telemetry archive queue"
      description="Events the server accepted and has not written to the archive yet. An agent's successful upload means queued, not archived. A queue whose oldest batch keeps getting older means the writer is not running or the object store is not taking writes."
      label="Telemetry archive queue"
    >
      <Callout tone={backlog.batches === 0 ? "success" : stale ? "warning" : "neutral"} role="status">
        {backlog.batches === 0 ? (
          "Empty: everything accepted has been written."
        ) : (
          <>
            {backlog.batches} batches, {backlog.events} events queued; the oldest has waited {minutes(backlog.oldestAgeMs ?? 0)}
            {stale ? " (the writer may be stuck)" : ""}.
          </>
        )}
      </Callout>
    </Section>
  );
}

function minutes(ms: number): string {
  return ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`;
}

/** "never" is a fact (no accepted request retained), "—" would read as unknown. */
function when(iso: string | null | undefined): string {
  return iso ? formatTime(new Date(iso)) : "never";
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}
