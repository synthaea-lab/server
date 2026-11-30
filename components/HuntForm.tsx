"use client";

import { useState } from "react";
import { EMPTY_HUNT_FORM, type HuntFormValues } from "@/lib/hunt/form";
import { Button, LinkButton } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { AboutPanel, QueryPanel, SchedulePanel } from "@/components/hunts/HuntFormPanels";
import { useSaveHunt } from "@/components/hunts/use-save-hunt";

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
  const [values, setValues] = useState<HuntFormValues>(initial ?? EMPTY_HUNT_FORM);
  const { save, pending, error } = useSaveHunt(huntId);

  function set<K extends keyof HuntFormValues>(key: K, value: HuntFormValues[K]) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    void save(values);
  }

  return (
    <form onSubmit={handleSubmit} className="max-w-3xl space-y-6">
      {queryInvalid && <InvalidStoredQueryNotice />}
      <AboutPanel values={values} set={set} />
      <QueryPanel values={values} set={set} />
      <SchedulePanel values={values} set={set} />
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
      <FormActions huntId={huntId} pending={pending} />
    </form>
  );
}

function InvalidStoredQueryNotice() {
  return (
    <Callout tone="caution" role="alert">
      The stored query of this hunt no longer parses, so the form shows the default query (last 7 days,
      no filter). Saving replaces the stored query: set the one you want before you save.
    </Callout>
  );
}

/** Cancel goes back to where the form was opened from: the hunt being changed, or the list. */
function FormActions({ huntId, pending }: { huntId: string | undefined; pending: boolean }) {
  const submitLabel = huntId ? "Save changes" : "Create hunt";
  return (
    <div className="flex items-center justify-end gap-2">
      <LinkButton href={huntId ? `/console/hunts/${huntId}` : "/console/hunts"} variant="ghost">
        Cancel
      </LinkButton>
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? "Saving…" : submitLabel}
      </Button>
    </div>
  );
}
