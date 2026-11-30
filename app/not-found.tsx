import Link from "next/link";
import { LogoMark } from "@/components/brand/Logo";
import { buttonClass } from "@/components/ui/Button";

/** What a missing page, or a record of another organization, answers: nothing about it, and a way back. */
export default function NotFound() {
  return (
    <main className="flex min-h-[70vh] flex-col items-center justify-center px-6 text-center">
      <LogoMark size={36} />
      <p className="mt-8 font-mono text-xs text-fg-subtle">404</p>
      <h1 className="mt-2 text-xl font-semibold tracking-tight text-fg">Nothing here</h1>
      <p className="mt-2 max-w-sm text-sm text-fg-muted">The page does not exist, or it belongs to an organization you are not signed in to.</p>
      <Link href="/console" className={`${buttonClass("secondary")} mt-6`}>
        Back to the overview
      </Link>
    </main>
  );
}
