import type { FleetAgent } from "@/lib/fleet/fleet";
import { correlatorSheddingSummary, etwSheddingSummary, iocFeedSummary, misorderingSummary, ringLossSummary } from "@/lib/fleet/health";
import { Panel, Section } from "@/components/ui/Page";

type Health = NonNullable<FleetAgent["health"]>;

type Counter = { label: string; value: string | number; loss?: boolean };

/** Every counter of a host's last beacon, in the two groups the hosts directory's views use. */
function counterGroups(health: Health): { title: string; counters: Counter[] }[] {
  return [
    {
      title: "Pipeline counters",
      counters: [
        { label: "Spool dropped", value: health.spoolDropped, loss: health.spoolDropped > 0 },
        { label: "Enrichment dropped", value: health.enrichDropped, loss: health.enrichDropped > 0 },
        { label: "Spool backlog", value: `${health.spoolBytes.toLocaleString("en-US")} B` },
        { label: "Alerts not written", value: health.alertsDropped, loss: health.alertsDropped > 0 },
        { label: "Rarity evidence", value: `${health.rarityApplied} applied, ${health.rarityWithheld} withheld, ${health.rarityUnapplied} lost`, loss: health.rarityUnapplied > 0 },
        { label: "Watchdog restarts", value: health.watchdogRestarts, loss: health.watchdogRestarts > 0 },
        { label: "Tamper events", value: health.tamperEvents, loss: health.tamperEvents > 0 },
      ],
    },
    {
      title: "Sensor counters",
      counters: [
        { label: "Parent images evicted", value: `${health.parentImageEvictedLive} live, ${health.parentImageEvictedDead} exited`, loss: health.parentImageEvictedLive > 0 },
        { label: "IOC feed", value: iocFeedSummary(health) },
        { label: "ETW caches shed", value: etwSheddingSummary(health.etwShedding) },
        { label: "Correlator shed", value: correlatorSheddingSummary(health.correlatorShedding) },
        { label: "eBPF events lost", value: ringLossSummary(health.ringLoss), loss: health.ringLoss.dropped > 0 },
        { label: "Events out of order", value: misorderingSummary(health.misordering) },
      ],
    },
  ];
}

/** The counters of a host's last beacon, a loss in the warning color, everything else plain. */
export function HostCounters({ health }: { health: Health }) {
  return (
    <>
      {counterGroups(health).map((group) => (
        <Section key={group.title} title={group.title} description="Since the agent started.">
          <Panel>
            <dl className="divide-y divide-line">
              {group.counters.map((counter) => (
                <div key={counter.label} className="flex items-baseline justify-between gap-4 px-4 py-2.5">
                  <dt className="text-xs text-fg-muted">{counter.label}</dt>
                  <dd className={`text-right text-xs tabular-nums ${counter.loss ? "font-medium text-warning" : "text-fg"}`}>{counter.value}</dd>
                </div>
              ))}
            </dl>
          </Panel>
        </Section>
      ))}
    </>
  );
}
