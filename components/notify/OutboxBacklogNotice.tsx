import type { OutboxBacklog } from "@/lib/notify/notifications-view";
import { Callout } from "@/components/ui/Callout";

/** How many notifications wait to be sent, and whether the outbox is backed up; nothing when none waits. */
export function OutboxBacklogNotice({ backlog }: { backlog: OutboxBacklog }) {
  const { waiting, stuck } = backlog;
  if (waiting === 0) return null;
  return (
    <div className="mb-6">
      <Callout tone={stuck > 0 ? "warning" : "neutral"} role="status">
        {waiting} notification{waiting === 1 ? "" : "s"} waiting to be sent
        {stuck > 0 ? `; ${stuck} not yet attempted for over 5 minutes, so the outbox is backed up.` : "."}
      </Callout>
    </div>
  );
}
