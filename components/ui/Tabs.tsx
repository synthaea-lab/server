import Link from "next/link";

export type Tab = { href: string; label: string; count?: number };

/** Sibling pages or views of one page, as links: each tab is a URL that can be shared. */
export function Tabs({ tabs, current, label }: { tabs: Tab[]; current: string; label: string }) {
  return (
    <nav aria-label={label} className="mb-6 flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map((tab) => {
        const active = tab.href === current;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={`-mb-px inline-flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
              active ? "border-accent text-fg" : "border-transparent text-fg-subtle hover:text-fg"
            }`}
          >
            {tab.label}
            {tab.count !== undefined && (
              <span className="rounded bg-fg/[0.07] px-1.5 text-2xs tabular-nums text-fg-muted">{tab.count}</span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
