import type { Metadata } from "next";
import { prisma } from "@/lib/prisma";
import { db } from "@/lib/db";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { loadFleet, type FleetAgent } from "@/lib/fleet/fleet";
import { loadIngestHealth, type AgentIngestHealth } from "@/lib/ingest/stats";
import { loadHostCounts, type HostCounts } from "@/lib/fleet/host-activity";
import { loadLakeBacklog, type LakeBacklog } from "@/lib/lake/backlog";
import { lakeEnabled } from "@/lib/lake/store";
import { countByStatus, FLEET_STATUS_LABEL, FLEET_STATUS_ORDER, FLEET_STATUS_TONE, FLEET_VIEWS, fleetView, fleetViewHref, type FleetView } from "@/lib/fleet/view";
import { NoOrganization } from "@/components/NoOrganization";
import { HostsTable, PipelineTable, SensorsTable } from "@/components/fleet/HostTables";
import { IngestTable, LakeBacklogPanel } from "@/components/fleet/IngestPanels";
import { EmptyState, PageHeader } from "@/components/ui/Page";
import { Stat } from "@/components/ui/Stat";
import { Tabs } from "@/components/ui/Tabs";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Hosts" };

const VIEW_DESCRIPTION: Record<FleetView, string> = {
  hosts: "Every enrolled host, worst first. Sensors that stopped reporting, and telemetry an agent had to drop, show here before they show as missing detections.",
  pipeline: "What each agent dropped, could not write, or restarted for, since it started.",
  sensors: "What each agent's sensors shed from their caches and buffers: events the rules never saw whole.",
  ingest: "What the server received from each agent, and the archive queue behind it.",
};

export default async function HostsPage({ searchParams }: { searchParams: { view?: string | string[] } }) {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const view = fleetView(searchParams.view);
  const now = new Date();
  const agents = await loadFleet(prisma, caller.tenantId, now);
  const data = agents.length === 0 ? null : await loadViewData(view, caller.tenantId, now);

  return (
    <div>
      <PageHeader title="Hosts" description={VIEW_DESCRIPTION[view]} />
      <StatusStats agents={agents} />
      <Tabs label="Host views" current={fleetViewHref(view)} tabs={FLEET_VIEWS.map((v) => ({ href: fleetViewHref(v.key), label: v.label }))} />
      {data === null ? (
        <EmptyState title="No agents enrolled yet">An agent appears here after it enrolls and sends its first heartbeat.</EmptyState>
      ) : (
        <ViewBody data={data} agents={agents} now={now} />
      )}
    </div>
  );
}

/** What a view reads beyond the agents themselves: each reads only what it shows. */
type ViewData =
  | { view: "hosts"; counts: Map<string, HostCounts> }
  | { view: "pipeline" | "sensors" }
  | { view: "ingest"; ingest: Map<string, AgentIngestHealth>; lakeBacklog: LakeBacklog | null };

async function loadViewData(view: FleetView, tenantId: string, now: Date): Promise<ViewData> {
  if (view === "pipeline" || view === "sensors") return { view };
  if (view === "ingest") {
    return {
      view,
      ingest: await loadIngestHealth(prisma, tenantId, now),
      // Only when the archive is on: otherwise nothing is queued and the panel would say nothing true.
      lakeBacklog: lakeEnabled() ? await loadLakeBacklog(db, tenantId, now) : null,
    };
  }
  return { view: "hosts", counts: await loadHostCounts(prisma, tenantId, now) };
}

function StatusStats({ agents }: { agents: FleetAgent[] }) {
  const counts = countByStatus(agents);
  return (
    <div className="mb-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
      {FLEET_STATUS_ORDER.map((status) => (
        <Stat key={status} label={FLEET_STATUS_LABEL[status]} value={counts[status]} tone={FLEET_STATUS_TONE[status]} />
      ))}
    </div>
  );
}

function ViewBody({ data, agents, now }: { data: ViewData; agents: FleetAgent[]; now: Date }) {
  if (data.view === "hosts") return <HostsTable agents={agents} counts={data.counts} now={now} />;
  if (data.view === "pipeline") return <PipelineTable agents={agents} />;
  if (data.view === "sensors") return <SensorsTable agents={agents} />;
  if (data.view === "ingest") {
    return (
      <>
        <IngestTable agents={agents} ingest={data.ingest} />
        {data.lakeBacklog && <LakeBacklogPanel backlog={data.lakeBacklog} />}
      </>
    );
  }
  return null;
}
