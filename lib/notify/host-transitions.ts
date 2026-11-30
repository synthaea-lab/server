import { and, arrayOverlaps, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { agentHealth, agents, notificationChannels, notificationStates } from "@/lib/db/schema";
import { fleetStatus, sensorsOf, lostRecently, type FleetStatus, type SensorState } from "@/lib/fleet/health";
import { prisma } from "@/lib/prisma";
import type { NotificationChannel } from "./channels";
import { enqueueForChannel, type JsonObject, type NotifyEvent } from "./outbox";
import { consoleUrl } from "./urls";
import { findActiveSilentCases } from "@/lib/cases/silent-agent-case";

/**
 * Host state transitions for the notification outbox (slice 2, #863).
 *
 * `degraded` is computed on read and expires with a clock (the loss window), so no beacon
 * marks the end of a loss: the transition is found by comparing what `fleetStatus` says now
 * with `NotificationState`, what **each channel** was last told about the host (per channel, not
 * per agent: a channel in cooldown must not make another channel miss the transition). The
 * delivery cron runs this every tick. `fleetStatus` itself is not changed by any of it.
 */

export type NotifyState = "healthy" | "degraded" | "silent";

/** `no_beacon` is an agent that is alive but sends no health: nothing to tell anyone. */
export function notifyState(status: FleetStatus): NotifyState {
  return status === "degraded" || status === "silent" ? status : "healthy";
}

export type Transition =
  | { kind: "event"; event: Extract<NotifyEvent, "host.degraded" | "host.silent" | "host.recovered"> }
  | { kind: "baseline" }
  | { kind: "none" };

/**
 * What a change of state means. The first evaluation of an agent (`notified` null) records
 * where it is without a message, so registering a channel does not announce every host that is
 * already degraded: the first message is its next change.
 */
export function transitionFor(notified: NotifyState | null, current: NotifyState): Transition {
  if (notified === null) return { kind: "baseline" };
  if (notified === current) return { kind: "none" };
  if (current === "degraded") return { kind: "event", event: "host.degraded" };
  if (current === "silent") return { kind: "event", event: "host.silent" };
  return { kind: "event", event: "host.recovered" };
}

const HOST_EVENTS = ["host.degraded", "host.silent", "host.recovered"];

function isNotifyState(v: string | null | undefined): v is NotifyState {
  return v === "healthy" || v === "degraded" || v === "silent";
}

type HostEvent = Extract<Transition, { kind: "event" }>["event"];
type HostChannel = Pick<NotificationChannel, "id" | "tenantId" | "events" | "cooldownSeconds">;
type Tally = { evaluated: number; baselined: number; enqueued: number };

/** What one tick works with: the same for every tenant and host it looks at. */
interface Run {
  db: Db;
  now: Date;
  env: Record<string, string | undefined>;
  tally: Tally;
}

/** An agent, and its last beacon's health when it has sent one. */
interface AgentWithHealth {
  agent: typeof agents.$inferSelect;
  health: Pick<typeof agentHealth.$inferSelect, "sensors" | "lossObservedAt"> | null;
}

interface Host {
  agent: AgentWithHealth["agent"];
  health: { sensors: SensorState[]; lossObservedAt: Date | null } | null;
  current: NotifyState;
}

/** One tenant's view: its channels, and what each channel was last told about each host. */
interface TenantView {
  tenantId: string;
  channels: HostChannel[];
  told: Map<string, string>;
}

/**
 * Looks at every host of every tenant that has a channel subscribed to a host event and, for
 * each such channel, enqueues one message per change from what that channel was told.
 *
 * - A channel's state for a host advances only when a row was enqueued for it, so a message held
 *   back by the cooldown is tried again on the next tick and is dropped for free if the host
 *   went back to where the channel last heard it was.
 * - A channel that does not subscribe to the event a change maps to has nothing to be told; its
 *   state advances without a row, otherwise it would never hear the next change.
 * - The first time a channel sees a host it records the state and sends nothing.
 */
export async function evaluateHostTransitions(
  db: Db,
  now = new Date(),
  env: Record<string, string | undefined> = process.env
): Promise<Tally> {
  const run: Run = { db, now, env, tally: { evaluated: 0, baselined: 0, enqueued: 0 } };
  const channels = await db
    .select()
    .from(notificationChannels)
    .where(
      and(
        eq(notificationChannels.kind, "webhook"),
        inArray(notificationChannels.status, ["active", "paused"]),
        arrayOverlaps(notificationChannels.events, HOST_EVENTS)
      )
    );
  for (const [tenantId, tenantChannels] of Array.from(groupByTenant(channels).entries())) {
    await evaluateTenant(run, tenantId, tenantChannels);
  }
  return run.tally;
}

function groupByTenant<T extends { tenantId: string }>(channels: T[]): Map<string, T[]> {
  const byTenant = new Map<string, T[]>();
  for (const c of channels) byTenant.set(c.tenantId, [...(byTenant.get(c.tenantId) ?? []), c]);
  return byTenant;
}

async function evaluateTenant(run: Run, tenantId: string, channels: HostChannel[]): Promise<void> {
  const tenantAgents = await run.db
    .select({ agent: agents, health: { sensors: agentHealth.sensors, lossObservedAt: agentHealth.lossObservedAt } })
    .from(agents)
    .leftJoin(agentHealth, eq(agentHealth.agentId, agents.id))
    .where(eq(agents.tenantId, tenantId));
  const states = await run.db
    .select()
    .from(notificationStates)
    .where(inArray(notificationStates.channelId, channels.map((c) => c.id)));
  const view: TenantView = { tenantId, channels, told: new Map(states.map((s) => [`${s.channelId}|${s.subject}`, s.state])) };
  const hosts = tenantAgents.map((row) => hostOf(row, run.now));
  const caseLinkOf = silentCaseLinker(run, tenantId, hosts);

  for (const host of hosts) {
    run.tally.evaluated++;
    // Looked up once per host, and only if a silent message is built.
    const caseLink = once(() => caseLinkOf(host.agent.enrollmentId));
    for (const channel of channels) await evaluateChannel(run, view, channel, host, caseLink);
  }
}

function hostOf({ agent, health: beacon }: AgentWithHealth, now: Date): Host {
  const health = beacon ? { sensors: sensorsOf(beacon.sensors), lossObservedAt: beacon.lossObservedAt } : null;
  return { agent, health, current: notifyState(fleetStatus(agent, health, now)) };
}

/**
 * The console link of a silent host's case. The silent-agent cron's cases, when it has opened
 * them by now, are looked up once per tenant, for every silent host, and only if a silent
 * message is built.
 */
function silentCaseLinker(run: Run, tenantId: string, hosts: Host[]): (enrollmentId: string) => Promise<string | null> {
  const silentCases = once(() =>
    // lib/cases has not moved to Drizzle yet: this read, outside any transaction, stays on Prisma
    // until it does.
    findActiveSilentCases(
      prisma,
      tenantId,
      hosts.filter((h) => h.current === "silent").map((h) => h.agent.enrollmentId)
    )
  );
  return async (enrollmentId) => {
    const c = (await silentCases()).get(enrollmentId);
    return c ? consoleUrl(run.env, `/console/cases/${c.id}`) : null;
  };
}

/** The first call runs `produce`; every later call returns that first call's promise. */
function once<T>(produce: () => Promise<T>): () => Promise<T> {
  let result: Promise<T> | undefined;
  return () => (result ??= produce());
}

async function evaluateChannel(
  run: Run,
  view: TenantView,
  channel: HostChannel,
  host: Host,
  caseLink: () => Promise<string | null>
): Promise<void> {
  const { agent, current } = host;
  const was = view.told.get(`${channel.id}|${agent.id}`);
  const notified = isNotifyState(was) ? was : null;
  const t = transitionFor(notified, current);
  if (t.kind === "none") return;

  const advance = () =>
    run.db
      .insert(notificationStates)
      .values({ channelId: channel.id, subject: agent.id, state: current })
      .onConflictDoUpdate({
        target: [notificationStates.channelId, notificationStates.subject],
        set: { state: current, updatedAt: new Date() },
      });

  if (t.kind === "baseline") {
    await advance();
    run.tally.baselined++;
    return;
  }
  if (!(channel.events ?? []).includes(t.event)) {
    await advance(); // nothing to tell this channel about this change
    return;
  }

  const caseUrl = t.event === "host.silent" ? await caseLink() : null;
  const written = await enqueueForChannel(
    run.db,
    channel,
    { tenantId: view.tenantId, event: t.event, subject: agent.id, occurredAt: run.now, data: messageData(run, t.event, host, notified, caseUrl) },
    run.now
  );
  if (written > 0) {
    await advance();
    run.tally.enqueued += written;
  }
}

/** The subject block and the state change; the fields of the change depend on where the host went. */
function messageData(
  run: Run,
  event: HostEvent,
  host: Host,
  notified: NotifyState | null,
  caseUrl: string | null
): JsonObject {
  const { agent, current } = host;
  return {
    subject: { id: agent.id, hostname: agent.hostname ?? null, console_url: consoleUrl(run.env, `/console/hosts/${agent.id}`) },
    change: { from: notified, to: current, ...changeDetails(event, host, run.now, caseUrl) },
  };
}

function changeDetails(event: HostEvent, host: Host, now: Date, caseUrl: string | null): JsonObject {
  if (event === "host.degraded") {
    const silentSensors = host.health ? host.health.sensors.filter((s) => s.silent).map((s) => s.name) : [];
    return { silent_sensors: silentSensors, telemetry_loss: lostRecently(host.health?.lossObservedAt, now) };
  }
  if (event === "host.silent") return { last_seen: host.agent.lastSeen.toISOString(), case_url: caseUrl };
  return {};
}
