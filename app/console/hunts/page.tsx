import type { Metadata } from "next";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { describeQuery, describeSchedule, runState, STATE_LABEL, STATE_TONE } from "@/lib/hunt/view";
import { newestRunsByHunt } from "@/lib/hunt/runs";
import { formatAge, formatTime } from "@/lib/ui/time";
import { DeleteHuntButton } from "@/components/DeleteHuntButton";
import { HuntTabs } from "@/components/HuntTabs";
import { NoOrganization } from "@/components/NoOrganization";
import { Badge } from "@/components/ui/Badge";
import { LinkButton } from "@/components/ui/Button";
import { EmptyState, Footnote, PageHeader } from "@/components/ui/Page";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Hunts" };

/** A tenant may have 200 hunts; one more row says the list was cut. */
const LIST_LIMIT = 200;

export default async function HuntsPage() {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const { tenantId } = caller;

  const found = await prisma.hunt.findMany({
    where: { tenantId },
    orderBy: { createdAt: "desc" },
    take: LIST_LIMIT + 1,
  });
  const truncated = found.length > LIST_LIMIT;
  const hunts = found.slice(0, LIST_LIMIT);
  // The newest run of each hunt says what is happening; the newest one with a result has the
  // numbers (they may be older than the newest run, which is then running or failed).
  const runs = await newestRunsByHunt(
    prisma,
    tenantId,
    hunts.map((hunt) => hunt.id)
  );
  const now = new Date();

  return (
    <div>
      <PageHeader
        title="Hunts"
        description="Saved searches over the detection store and the event archive, run by hand or on a schedule. A run counts what matches in its window, and how much of it arrived since the previous run."
        actions={
          <LinkButton href="/console/hunts/new" variant="primary">
            New hunt
          </LinkButton>
        }
      />
      <HuntTabs current="/console/hunts" />

      {hunts.length === 0 ? (
        <EmptyState
          title="No hunts yet"
          action={
            <LinkButton href="/console/hunts/new" variant="primary">
              New hunt
            </LinkButton>
          }
        >
          Save a search to run it again by hand or on a schedule, and be told when it finds something new.
        </EmptyState>
      ) : (
        <Table label="Hunts">
          <THead>
            <Th>Hunt</Th>
            <Th>Schedule</Th>
            <Th>Last run</Th>
            <Th align="right">Matches</Th>
            <Th align="right">New</Th>
            <Th>
              <span className="sr-only">Actions</span>
            </Th>
          </THead>
          <TBody>
            {hunts.map((hunt) => {
              const latest = runs.get(hunt.id)?.latest ?? null;
              const state = latest ? runState(latest, now) : null;
              const withResult = runs.get(hunt.id)?.result ?? null;
              // The numbers of an older run than the newest one say where they come from.
              const stale = withResult && latest && withResult.startedAt.getTime() !== latest.startedAt.getTime();
              return (
                <Tr key={hunt.id}>
                  <Td className="max-w-md">
                    <Link href={`/console/hunts/${hunt.id}`} className="font-medium text-fg hover:text-accent">
                      {hunt.name}
                    </Link>
                    <p className="mt-0.5 truncate font-mono text-2xs text-fg-subtle">{describeQuery(hunt.query)}</p>
                  </Td>
                  <Td className="whitespace-nowrap">{describeSchedule(hunt.scheduleMinutes, hunt.active)}</Td>
                  <Td className="whitespace-nowrap">
                    {latest && state ? (
                      <span className="flex items-center gap-2">
                        <Badge tone={STATE_TONE[state]} dot>
                          {STATE_LABEL[state]}
                        </Badge>
                        <span className="text-xs" title={formatTime(latest.startedAt)}>
                          {formatAge(latest.startedAt, now)}
                        </span>
                      </span>
                    ) : (
                      <span className="text-fg-subtle">Never run</span>
                    )}
                  </Td>
                  <Td numeric>
                    {withResult ? withResult.matchCount : "–"}
                    {stale && withResult && <span className="block text-2xs text-fg-subtle">from {formatTime(withResult.startedAt)}</span>}
                  </Td>
                  <Td numeric>
                    {withResult && withResult.newMatchCount > 0 ? <Badge tone="accent">{withResult.newMatchCount}</Badge> : withResult ? withResult.newMatchCount : "–"}
                  </Td>
                  <Td className="text-right">
                    <DeleteHuntButton huntId={hunt.id} name={hunt.name} />
                  </Td>
                </Tr>
              );
            })}
          </TBody>
        </Table>
      )}
      {truncated && <Footnote>Only the newest {LIST_LIMIT} hunts are listed.</Footnote>}
    </div>
  );
}
