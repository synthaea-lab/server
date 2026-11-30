/**
 * The console's map: every page an analyst reaches from the sidebar, grouped by the job it serves.
 * Pure, and safe in a client bundle; `activeHref` is tested without rendering anything.
 */

export type NavIcon = "overview" | "cases" | "fleet-cases" | "hunts" | "search" | "fleet" | "notifications";

export type NavItem = { href: string; label: string; icon: NavIcon };

export type NavSection = { title: string | null; items: NavItem[] };

export const NAV_SECTIONS: NavSection[] = [
  { title: null, items: [{ href: "/console", label: "Overview", icon: "overview" }] },
  {
    title: "Investigate",
    items: [
      { href: "/console/cases", label: "Cases", icon: "cases" },
      { href: "/console/fleet-cases", label: "Fleet cases", icon: "fleet-cases" },
      { href: "/console/hunts", label: "Hunts", icon: "hunts" },
      { href: "/console/hunts/search", label: "Search", icon: "search" },
    ],
  },
  { title: "Fleet", items: [{ href: "/console/ops", label: "Hosts & health", icon: "fleet" }] },
  { title: "Settings", items: [{ href: "/console/notifications", label: "Notifications", icon: "notifications" }] },
];

function within(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * The item a page belongs to: the longest href that the path is, or is under. "/console" is
 * every page's prefix, so it only wins on itself; "/console/hunts/search" beats "/console/hunts".
 */
export function activeHref(pathname: string, sections: NavSection[] = NAV_SECTIONS): string | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  let best: string | null = null;
  for (const item of sections.flatMap((section) => section.items)) {
    const matches = item.href === "/console" ? path === item.href : within(path, item.href);
    if (matches && (best === null || item.href.length > best.length)) best = item.href;
  }
  return best;
}
