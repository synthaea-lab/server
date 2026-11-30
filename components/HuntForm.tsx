"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { SEVERITIES } from "@/lib/hunt/hunt";
import { EVENT_FILTERS } from "@/lib/hunt/events";
import {
  EMPTY_HUNT_FORM,
  huntFormToBody,
  saveResponseMessage,
  type HuntFormValues,
} from "@/lib/hunt/form";
import { isSignInRedirect, SESSION_ENDED_MESSAGE } from "@/lib/access/session-redirect";
import { Button, LinkButton } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { Check, CheckGroup, Field, INPUT_CLASS } from "@/components/ui/Field";
import { Panel } from "@/components/ui/Page";

/**
 * Creates a hunt (`huntId` absent) or changes one (`huntId` set). `queryInvalid` is a stored query
 * that no longer parses: the form then shows the default query, and saving replaces the stored one.
 */
export function HuntForm({
  huntId,
  initial,
  queryInvalid = false,
}: {
  huntId?: string;
  initial?: HuntFormValues;
  queryInvalid?: boolean;
}) {
  const router = useRouter();
  const [values, setValues] = useState<HuntFormValues>(initial ?? EMPTY_HUNT_FORM);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function set<K extends keyof HuntFormValues>(key: K, value: HuntFormValues[K]) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const result = huntFormToBody(values);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setPending(true);
    try {
      const res = await fetch(huntId ? `/api/hunts/${huntId}` : "/api/hunts", {
        method: huntId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(result.body),
      });
      if (isSignInRedirect(res)) {
        setError(SESSION_ENDED_MESSAGE);
        return;
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(saveResponseMessage(res.status, body));
        return;
      }
      const saved = (body as { hunt?: { id?: string } }).hunt?.id ?? huntId;
      router.push(saved ? `/console/hunts/${saved}` : "/console/hunts");
      router.refresh();
    } catch {
      setError("The request did not reach the server");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="max-w-3xl space-y-6">
      {queryInvalid && (
        <Callout tone="caution" role="alert">
          The stored query of this hunt no longer parses, so the form shows the default query (last 7 days,
          no filter). Saving replaces the stored query: set the one you want before you save.
        </Callout>
      )}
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

      <FormPanel title="Schedule" description="A scheduled hunt runs on its own and can notify a webhook when it finds something new.">
        <Field label="Run every (minutes)" htmlFor="hunt-schedule" hint="5 to 10080 (a week). Empty: manual only.">
          <input id="hunt-schedule" className={INPUT_CLASS} inputMode="numeric" value={values.scheduleMinutes}
            onChange={(e) => set("scheduleMinutes", e.target.value)} />
        </Field>
        <Check checked={values.active} onChange={(e) => set("active", e.target.checked)}>
          <span className="text-sm text-fg-muted">Active (a paused hunt keeps its history and is not run on its schedule)</span>
        </Check>
      </FormPanel>

      {huntId && (
        <p className="text-xs text-fg-subtle">
          Changing the query starts a new query version; past runs keep the query they ran.
        </p>
      )}
      {error && (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      )}
      <div className="flex items-center justify-end gap-2">
        <LinkButton href={huntId ? `/console/hunts/${huntId}` : "/console/hunts"} variant="ghost">
          Cancel
        </LinkButton>
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "Saving…" : huntId ? "Save changes" : "Create hunt"}
        </Button>
      </div>
    </form>
  );
}

type FieldsProps = {
  values: HuntFormValues;
  set: <K extends keyof HuntFormValues>(key: K, value: HuntFormValues[K]) => void;
};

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

/** The window and the exact-match filters of a hunt over the event archive. */
function EventQueryFields({ values, set }: FieldsProps) {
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
function DetectionQueryFields({ values, set }: FieldsProps) {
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
