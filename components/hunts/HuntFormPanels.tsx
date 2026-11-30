"use client";

import { Check, Field, INPUT_CLASS } from "@/components/ui/Field";
import { Panel } from "@/components/ui/Page";
import { DetectionQueryFields, EventQueryFields, type HuntFieldsProps } from "@/components/hunts/HuntQueryFields";

/** One titled group of the form. */
function FormPanel({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <Panel className="grid gap-6 p-5 md:grid-cols-[180px_1fr]">
      <div>
        <h2 className="text-sm font-semibold text-fg">{title}</h2>
        <p className="mt-1 text-xs leading-5 text-fg-subtle">{description}</p>
      </div>
      <div className="space-y-5">{children}</div>
    </Panel>
  );
}

/** The hunt's name and description. */
export function AboutPanel({ values, set }: HuntFieldsProps) {
  return (
    <FormPanel title="About" description="How the hunt appears in the list and in notifications.">
      <Field label="Name" htmlFor="hunt-name">
        <input id="hunt-name" className={INPUT_CLASS} value={values.name} maxLength={120} required
          onChange={(e) => set("name", e.target.value)} />
      </Field>
      <Field label="Description (optional)" htmlFor="hunt-description">
        <textarea id="hunt-description" className={INPUT_CLASS} rows={2} value={values.description} maxLength={2000}
          onChange={(e) => set("description", e.target.value)} />
      </Field>
    </FormPanel>
  );
}

/** Where the hunt searches, and the fields of the query that source takes. */
export function QueryPanel({ values, set }: HuntFieldsProps) {
  return (
    <FormPanel title="Query" description="What each run looks for, counted back from the moment it starts.">
      <Field
        label="Search in"
        htmlFor="hunt-source"
        hint="The archive holds every event the agents sent, for the tenant's retention. It is read when the hunt runs; it is off when the telemetry lake is not configured."
      >
        <select id="hunt-source" className={INPUT_CLASS} value={values.source}
          onChange={(e) => set("source", e.target.value === "events" ? "events" : "detections")}>
          <option value="detections">Detections</option>
          <option value="events">Event archive (telemetry lake)</option>
        </select>
      </Field>
      {values.source === "events" ? <EventQueryFields values={values} set={set} /> : <DetectionQueryFields values={values} set={set} />}
    </FormPanel>
  );
}

/** How often the hunt runs on its own, and whether it is paused. */
export function SchedulePanel({ values, set }: HuntFieldsProps) {
  return (
    <FormPanel title="Schedule" description="A scheduled hunt runs on its own and can notify a webhook when it finds something new.">
      <Field label="Run every (minutes)" htmlFor="hunt-schedule" hint="5 to 10080 (a week). Empty: manual only.">
        <input id="hunt-schedule" className={INPUT_CLASS} inputMode="numeric" value={values.scheduleMinutes}
          onChange={(e) => set("scheduleMinutes", e.target.value)} />
      </Field>
      <Check checked={values.active} onChange={(e) => set("active", e.target.checked)}>
        <span className="text-sm text-fg-muted">Active (a paused hunt keeps its history and is not run on its schedule)</span>
      </Check>
    </FormPanel>
  );
}
