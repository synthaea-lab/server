"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { activeHref, NAV_SECTIONS } from "@/lib/ui/navigation";
import { NavIcon } from "./NavIcon";

/** The sidebar's links, with the current page marked. A client component only for the path. */
export function SidebarNav() {
  const current = activeHref(usePathname() ?? "");
  return (
    <nav aria-label="Console" className="flex gap-1 overflow-x-auto md:flex-col md:gap-6 md:overflow-visible">
      {NAV_SECTIONS.map((section) => (
        <div key={section.title ?? "home"} className="flex gap-1 md:flex-col">
          {section.title && (
            <p className="hidden px-2 pb-1 text-2xs font-medium uppercase tracking-wider text-fg-subtle md:block">{section.title}</p>
          )}
          {section.items.map((item) => {
            const active = item.href === current;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`flex items-center gap-2.5 whitespace-nowrap rounded-md px-2 py-1.5 text-sm transition-colors ${
                  active ? "bg-raised font-medium text-fg" : "text-fg-muted hover:bg-raised/60 hover:text-fg"
                }`}
              >
                <span className={active ? "text-accent" : "text-fg-subtle"}>
                  <NavIcon name={item.icon} />
                </span>
                {item.label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
