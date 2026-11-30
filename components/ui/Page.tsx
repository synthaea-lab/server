import Link from "next/link";
import type { ReactNode } from "react";

/** The way back up from a detail page: "← Hunts". */
export type BackLink = { href: string; label: string };

/** The top of every console page: where it sits, what it is, and its main actions. */
export function PageHeader({
  title,
  description,
  back,
  meta,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  back?: BackLink;
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="mb-8">
      {back && (
        <Link href={back.href} className="mb-3 inline-flex items-center gap-1 text-xs font-medium text-fg-subtle hover:text-fg">
          <span aria-hidden>←</span> {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-3xl">
          <h1 className="text-xl font-semibold tracking-tight text-fg">{title}</h1>
          {meta && <div className="mt-2 flex flex-wrap items-center gap-2">{meta}</div>}
          {description && <p className="mt-2 text-sm leading-6 text-fg-muted">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-start gap-2">{actions}</div>}
      </div>
    </header>
  );
}

/** A titled block of a page; `aside` sits right of the title (a count, a link, a button). */
export function Section({
  title,
  description,
  aside,
  label,
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
  label?: string;
  children: ReactNode;
}) {
  return (
    <section className="mt-10 first:mt-0" aria-label={label}>
      {(title || aside) && (
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div className="max-w-3xl">
            {title && <h2 className="text-sm font-semibold text-fg">{title}</h2>}
            {description && <p className="mt-1 text-xs leading-5 text-fg-muted">{description}</p>}
          </div>
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

/** A bordered surface. */
export function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-lg border border-line bg-surface shadow-panel ${className}`}>{children}</div>;
}

/** What a list shows before it has anything: what will appear, and how it gets there. */
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-lg border border-dashed border-line-strong px-6 py-12 text-center">
      <span aria-hidden className="mb-4 grid h-10 w-10 place-items-center rounded-full border border-line bg-surface">
        <span className="h-2 w-2 rounded-full bg-fg-subtle" />
      </span>
      <p className="text-sm font-medium text-fg">{title}</p>
      {children && <p className="mt-1 max-w-md text-sm text-fg-muted">{children}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** A fine print line under a list or a table: a limit, a definition, a caveat. */
export function Footnote({ children }: { children: ReactNode }) {
  return <p className="mt-3 text-xs leading-5 text-fg-subtle">{children}</p>;
}
