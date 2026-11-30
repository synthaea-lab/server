import type { ReactNode } from "react";

export type Definition = { term: string; value: ReactNode };

/** The facts of a record, in a grid of term and value. */
export function DefinitionList({ items }: { items: Definition[] }) {
  return (
    <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-line bg-line shadow-panel sm:grid-cols-2 lg:grid-cols-3">
      {items.map((item, index) => (
        <div key={`${index}-${item.term}`} className="bg-surface px-4 py-3">
          <dt className="text-2xs font-medium uppercase tracking-wider text-fg-subtle">{item.term}</dt>
          <dd className="mt-1.5 text-sm text-fg">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
