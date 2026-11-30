/**
 * The console's map: every page an analyst reaches from the sidebar, grouped by the job it serves.
 * Pure, and safe in a client bundle; `activeHref` is tested without rendering anything.
 */

export type NavIcon = "home" | "cases" | "detections" | "hunts" | "hosts" | "content" | "notifications";

export type NavItem = { href: string; label: string; icon: NavIcon };

export type NavSection = { title: string | null; items: NavItem[] };

export const NAV_SECTIONS: NavSection[] = [
  {
    title: null,
    items: [
      { href: "/console", label: "Home", icon: "home" },
      { href: "/console/cases", label: "Cases", icon: "cases" },
      { href: "/console/detections", label: "Detections", icon: "detections" },
      { href: "/console/hunts", label: "Hunts", icon: "hunts" },
    ],
  },
  {
    title: "Fleet",
    items: [
      { href: "/console/hosts", label: "Hosts", icon: "hosts" },
      { href: "/console/content", label: "Content", icon: "content" },
    ],
  },
  { title: "Settings", items: [{ href: "/console/notifications", label: "Notifications", icon: "notifications" }] },
];

/**
 * Pages that belong to a sidebar item without being under its path: a fleet case is a case.
 */
const ALIASES: Record<string, string> = {
  "/console/fleet-cases": "/console/cases",
};

function within(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * The item a page belongs to: the longest href that the path is, or is under. "/console" is
 * every page's prefix, so it only wins on itself.
 */
export function activeHref(pathname: string, sections: NavSection[] = NAV_SECTIONS): string | null {
  const trimmed = pathname.replace(/\/+$/, "") || "/";
  const alias = Object.keys(ALIASES).find((from) => within(trimmed, from));
  const path = alias ? ALIASES[alias] : trimmed;
  let best: string | null = null;
  for (const item of sections.flatMap((section) => section.items)) {
    const matches = item.href === "/console" ? path === item.href : within(path, item.href);
    if (matches && (best === null || item.href.length > best.length)) best = item.href;
  }
  return best;
}
