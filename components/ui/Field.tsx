import type { ReactNode } from "react";

/** The classes of a text input, a select or a textarea. */
export const INPUT_CLASS =
  "mt-1.5 block w-full rounded-md border border-line-strong bg-canvas px-3 py-1.5 text-sm text-fg shadow-sm " +
  "placeholder:text-fg-subtle focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/30";

export const LABEL_CLASS = "block text-sm font-medium text-fg";

export const CHECKBOX_CLASS = "h-4 w-4 rounded border-line-strong bg-canvas accent-[rgb(var(--accent-strong))]";

/** A label, its control and the hint under it. */
export function Field({ label, htmlFor, hint, children }: { label: ReactNode; htmlFor?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <label className={LABEL_CLASS} htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {hint && <p className="mt-1.5 text-xs leading-5 text-fg-subtle">{hint}</p>}
    </div>
  );
}

/** A group of checkboxes under one legend. */
export function CheckGroup({ legend, hint, children }: { legend: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <fieldset>
      <legend className={LABEL_CLASS}>{legend}</legend>
      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-sm text-fg-muted">{children}</div>
      {hint && <p className="mt-1.5 text-xs leading-5 text-fg-subtle">{hint}</p>}
    </fieldset>
  );
}

export function Check({ children, ...input }: React.InputHTMLAttributes<HTMLInputElement> & { children: ReactNode }) {
  return (
    <label className="inline-flex items-center gap-2">
      <input type="checkbox" className={CHECKBOX_CLASS} {...input} />
      {children}
    </label>
  );
}
