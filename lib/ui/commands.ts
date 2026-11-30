import { NAV_SECTIONS } from "@/lib/ui/navigation";

/**
 * The command bar's own entries: every page of the sidebar and the console's main actions, found
 * without the server. Pure, and safe in a client bundle.
 */
export type Command = { group: string; label: string; detail: string; href: string };

export const PAGE_COMMANDS: Command[] = [
  ...NAV_SECTIONS.flatMap((section) => section.items.map((item) => ({ group: "page", label: item.label, detail: "page", href: item.href }))),
  { group: "action", label: "New hunt", detail: "action", href: "/console/hunts/new" },
  { group: "action", label: "Search detections and cases", detail: "action", href: "/console/hunts/search" },
  { group: "action", label: "Detections not in a case", detail: "view", href: "/console/detections?ungrouped=1" },
  { group: "action", label: "Closed cases", detail: "view", href: "/console/cases?view=closed" },
];

/** Whether a command answers what was typed: every word is in its label. Nothing typed shows all. */
export function commandMatches(command: Command, typed: string): boolean {
  const label = command.label.toLowerCase();
  return typed
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => label.includes(word));
}
