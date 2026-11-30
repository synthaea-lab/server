import type { ReactNode } from "react";
import Link from "next/link";
import { Wordmark } from "@/components/brand/Logo";
import { SidebarNav } from "@/components/shell/SidebarNav";
import { SignOutButton } from "@/components/shell/SignOutButton";
import { loadConsoleIdentity } from "@/lib/access/console-session";

// Read per request: the session needs a database, which does not exist at build time.
export const dynamic = "force-dynamic";

export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const identity = await loadConsoleIdentity();
  return (
    <div className="min-h-screen md:flex">
      <aside className="border-b border-line bg-surface/60 md:fixed md:inset-y-0 md:flex md:w-60 md:flex-col md:border-b-0 md:border-r">
        <div className="flex h-14 items-center justify-between px-4">
          <Link href="/console" aria-label="Synthaea overview">
            <Wordmark />
          </Link>
          {identity && (
            <span className="md:hidden">
              <SignOutButton />
            </span>
          )}
        </div>
        {identity?.organization && (
          <div className="mx-3 mb-4 hidden rounded-md border border-line bg-canvas px-2.5 py-2 md:block">
            <p className="text-2xs font-medium uppercase tracking-wider text-fg-subtle">Organization</p>
            <p className="mt-0.5 truncate text-sm font-medium text-fg">{identity.organization}</p>
          </div>
        )}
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
