"use client";

import { SEVERITIES } from "@/lib/hunt/hunt";
import { EVENT_FILTERS } from "@/lib/hunt/events";
import type { HuntFormValues } from "@/lib/hunt/form";
import { Check, CheckGroup, Field, INPUT_CLASS } from "@/components/ui/Field";

/** The form's values and the setter of one of them, as every group of hunt fields takes them. */
export type HuntFieldsProps = {
  values: HuntFormValues;
  set: <K extends keyof HuntFormValues>(key: K, value: HuntFormValues[K]) => void;
};

/** The window and the exact-match filters of a hunt over the event archive. */
export function EventQueryFields({ values, set }: HuntFieldsProps) {
  return (
    <>
      <Field label="Look back (UTC days)" htmlFor="hunt-days" hint="Whole UTC days including today (1 is today only), from the start of each run. 1 to 90.">
        <input id="hunt-days" className={INPUT_CLASS} inputMode="numeric" value={values.lastDays}
          onChange={(e) => set("lastDays", e.target.value)} />
      </Field>
      <Field label="Event types" htmlFor="hunt-types" hint="Lowercase names as the archive stores them. Empty: every type.">
        <input id="hunt-types" className={`${INPUT_CLASS} font-mono`} placeholder="exec, dns_query" value={values.types}
          onChange={(e) => set("types", e.target.value)} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        {EVENT_FILTERS.map((name) => (
          <Field key={name} label={<span className="font-mono text-xs">{name}</span>} htmlFor={`hunt-where-${name}`}>
            <input id={`hunt-where-${name}`} className={`${INPUT_CLASS} font-mono`} value={values.where[name]}
              onChange={(e) => set("where", { ...values.where, [name]: e.target.value })} />
          </Field>
        ))}
      </div>
      <p className="text-xs leading-5 text-fg-subtle">Exact matches on the event&apos;s typed columns, all of which must hold. Empty: no filter. A run counts up to 1000 events and keeps the newest 50.</p>
    </>
  );
}

/** The window and the filters of a hunt over the detection store. */
export function DetectionQueryFields({ values, set }: HuntFieldsProps) {
  return (
    <>
      <Field label="Look back (hours)" htmlFor="hunt-hours" hint="From the start of each run, so a scheduled hunt keeps meaning “recently”. 1 to 2160 (90 days).">
        <input id="hunt-hours" className={INPUT_CLASS} inputMode="numeric" value={values.lastHours}
          onChange={(e) => set("lastHours", e.target.value)} />
      </Field>
      <Field label="ATT&CK techniques" htmlFor="hunt-techniques" hint="T1059 also matches its sub-techniques; T1059.001 only itself. Empty: any.">
        <input id="hunt-techniques" className={`${INPUT_CLASS} font-mono`} placeholder="T1059, T1003.001" value={values.techniques}
          onChange={(e) => set("techniques", e.target.value)} />
      </Field>
      <SeverityChecks values={values} set={set} />
      <Field label="Hosts (agent ids)" htmlFor="hunt-agents" hint="One per line or separated by commas. Empty: every host.">
        <textarea id="hunt-agents" className={`${INPUT_CLASS} font-mono`} rows={2} value={values.agentIds}
          onChange={(e) => set("agentIds", e.target.value)} />
      </Field>
      <Field label="Text" htmlFor="hunt-text" hint="A literal, case-insensitive substring of the detection’s event, 3 to 256 characters. Empty: no text filter.">
        <input id="hunt-text" className={INPUT_CLASS} value={values.text} maxLength={256}
          onChange={(e) => set("text", e.target.value)} />
      </Field>
    </>
  );
}

/** One box per severity; the ticked ones are kept in the canonical severity order. */
function SeverityChecks({ values, set }: HuntFieldsProps) {
  return (
    <CheckGroup legend="Severities" hint="None ticked: any severity.">
      {SEVERITIES.map((severity) => (
        <Check key={severity} checked={values.severities.includes(severity)}
          onChange={(e) =>
            set("severities", e.target.checked
              ? SEVERITIES.filter((s) => s === severity || values.severities.includes(s))
              : values.severities.filter((s) => s !== severity))
          }>
          {severity}
        </Check>
      ))}
    </CheckGroup>
  );
}
