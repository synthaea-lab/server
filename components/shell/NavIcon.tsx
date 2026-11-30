import type { NavIcon as NavIconName } from "@/lib/ui/navigation";

/** 16 px line icons, one per sidebar item, drawn in the text color. */
const PATHS: Record<NavIconName, string> = {
  overview: "M3 3h4v6H3zM9 3h4v3H9zM9 8h4v5H9zM3 11h4v2H3z",
  cases: "M2.5 4.5h11v8h-11zM6 4.5V3h4v1.5M2.5 8h11",
  "fleet-cases": "M4 5.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM12 5.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM8 13.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM5 5l2.3 5M11 5l-2.3 5",
  hunts: "M8 13.5A5.5 5.5 0 1 0 8 2.5a5.5 5.5 0 0 0 0 11zM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 1v2M8 13v2M1 8h2M13 8h2",
  search: "M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM10.5 10.5 14 14",
  fleet: "M2.5 3.5h11v6h-11zM6 12.5h4M8 9.5v3M5 6.5h1.5l1-1.5 1 3 1-1.5H11",
  notifications: "M4 11V7a4 4 0 1 1 8 0v4l1 1.5H3zM6.5 13.5a1.5 1.5 0 0 0 3 0",
};

export function NavIcon({ name }: { name: NavIconName }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="shrink-0">
      <path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
