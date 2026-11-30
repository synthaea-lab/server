import type { NavIcon as NavIconName } from "@/lib/ui/navigation";

/** 16 px line icons, one per sidebar item, drawn in the text color. */
const PATHS: Record<NavIconName, string> = {
  home: "M2.5 7 8 2.5 13.5 7v6.5h-4v-4h-3v4h-4z",
  cases: "M2.5 4.5h11v8h-11zM6 4.5V3h4v1.5M2.5 8h11",
  detections: "M1.5 8h3l1.5-4 2.5 8 1.5-4h4.5",
  hunts: "M8 13.5A5.5 5.5 0 1 0 8 2.5a5.5 5.5 0 0 0 0 11zM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 1v2M8 13v2M1 8h2M13 8h2",
  hosts: "M2.5 3h11v6.5h-11zM6 13h4M8 9.5V13",
  content: "M8 1.5 14 4.5 8 7.5 2 4.5zM2 8l6 3 6-3M2 11.5l6 3 6-3",
  notifications: "M4 11V7a4 4 0 1 1 8 0v4l1 1.5H3zM6.5 13.5a1.5 1.5 0 0 0 3 0",
};

export function NavIcon({ name }: { name: NavIconName }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="shrink-0">
      <path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
