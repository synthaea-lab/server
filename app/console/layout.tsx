import type { ReactNode } from "react";
import Link from "next/link";
import { Wordmark } from "@/components/brand/Logo";
import { SidebarNav } from "@/components/shell/SidebarNav";
import { SignOutButton } from "@/components/shell/SignOutButton";
import { CommandBar } from "@/components/shell/CommandBar";
import { loadConsoleIdentity } from "@/lib/access/console-session";

// Read per request: the session needs a database, which does not exist at build time.
export const dynamic = "force-dynamic";

export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const identity = await loadConsoleIdentity();
  return (
    <div className="min-h-screen md:flex">
      <aside className="border-b border-line bg-surface/60 md:fixed md:inset-y-0 md:flex md:w-60 md:flex-col md:border-b-0 md:border-r">
        <div className="flex h-14 items-center justify-between px-4">
          <Link href="/console" aria-label="Synthaea home" className="flex min-w-0 items-center gap-3">
            <Wordmark />
            {identity?.organization && (
              <span className="hidden min-w-0 truncate border-l border-line pl-3 text-xs text-fg-muted md:block" title="Organization">
                {identity.organization}
              </span>
            )}
          </Link>
          {identity && (
            <span className="md:hidden">
              <SignOutButton />
            </span>
          )}
        </div>
        <div className="hidden px-3 pb-4 md:block">
          <CommandBar />
        </div>
        <div className="px-3 pb-3 md:flex-1 md:overflow-y-auto">
          <SidebarNav />
        </div>
        {identity && (
          <div className="hidden items-center justify-between gap-2 border-t border-line px-4 py-3 md:flex">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-fg">{identity.name}</p>
              <p className="truncate text-xs text-fg-subtle">{identity.email}</p>
            </div>
            <SignOutButton />
          </div>
        )}
      </aside>
      <main className="min-w-0 flex-1 md:pl-60">
        <div className="mx-auto max-w-6xl px-5 py-8 sm:px-8 lg:py-10">{children}</div>
      </main>
    </div>
  );
}
