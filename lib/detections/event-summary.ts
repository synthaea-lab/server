/**
 * The few fields of a detection's event an analyst reads first, by event type: for a process start
 * the parent, the image and the command line; for a file, its path; for a connection, the address;
 * for a lookup, the name. Pure, and safe in a client bundle. Every value is agent data: it is shown
 * as text and never trusted as markup, and a field of the wrong type is left out.
 */

export type EventSummary = {
  type: string;
  /** The process the event is about: its image, or its short name when the image is unknown. */
  process: string | null;
  parent: string | null;
  commandLine: string | null;
  user: string | null;
  sha256: string | null;
  /** What the process acted on: a path, an address, a domain. */
  target: string | null;
};

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function targetOf(e: Record<string, unknown>): string | null {
  if (e.type === "connect") {
    const address = text(e.daddr);
    const port = typeof e.dport === "number" || typeof e.dport === "string" ? e.dport : null;
    return address && port !== null ? `${address}:${port}` : address;
  }
  if (e.type === "dns_query") return text(e.query);
  if (e.type === "file_rename") return text(e.new_path) ?? text(e.old_path);
  return text(e.path);
}

export function eventSummary(event: unknown): EventSummary {
  const e = record(event);
  const meta = record(e.meta);
  return {
    type: text(e.type) ?? "event",
    process: text(e.image_path) ?? text(meta.comm),
    parent: text(e.parent_image_path) ?? text(e.parent_comm),
    commandLine: text(e.cmdline),
    user: text(e.user),
    sha256: text(e.sha256),
    target: targetOf(e),
  };
}
