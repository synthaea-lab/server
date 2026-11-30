import type { ReactNode, TdHTMLAttributes, ThHTMLAttributes } from "react";

/** A table in its frame: scrolls sideways inside the frame when the page is narrower. */
export function Table({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-surface shadow-panel">
      <table className="min-w-full text-sm" aria-label={label}>
        {children}
      </table>
    </div>
  );
}

export function THead({ children }: { children: ReactNode }) {
  return (
    <thead className="border-b border-line text-left text-2xs font-medium uppercase tracking-wider text-fg-subtle">
      <tr>{children}</tr>
    </thead>
  );
}

type Align = { align?: "left" | "right" };

export function Th({ align = "left", className = "", ...props }: ThHTMLAttributes<HTMLTableCellElement> & Align) {
  return <th className={`whitespace-nowrap px-4 py-2.5 font-medium ${align === "right" ? "text-right" : ""} ${className}`} {...props} />;
}

export function TBody({ children }: { children: ReactNode }) {
  return <tbody className="divide-y divide-line">{children}</tbody>;
}

export function Tr({ children, className = "", id }: { children: ReactNode; className?: string; id?: string }) {
  return (
    <tr id={id} className={`scroll-mt-6 transition-colors hover:bg-raised/60 target:bg-accent/10 ${className}`}>
      {children}
    </tr>
  );
}

/** A cell; `numeric` right-aligns it with tabular figures, `mono` is for ids, hashes and paths. */
export function Td({
  numeric = false,
  mono = false,
  className = "",
  ...props
}: TdHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean; mono?: boolean }) {
  const kind = numeric ? "text-right tabular-nums text-fg" : mono ? "font-mono text-xs text-fg-muted" : "text-fg-muted";
  return <td className={`px-4 py-2.5 align-middle ${kind} ${className}`} {...props} />;
}
