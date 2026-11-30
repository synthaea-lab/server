"use client";

import { useState } from "react";
import type { GraduationForm } from "@/lib/hunt/view";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Page";
import { BenignLookalikeFields, DraftFiles, GraduationFailure, PlatformField } from "@/components/hunts/GraduationSections";
import { useGraduation } from "@/components/hunts/use-graduation";

const EMPTY_GRADUATION_FORM: GraduationForm = {
  platform: "linux",
  negativeImage: "",
  negativeCmdline: "",
  negativeNote: "",
};

/**
 * "Draft Sigma rule" and "Draft IOC set" on a hunt (#618, #934, #61's graduation box): asks for
 * the assisted draft of the hunt's newest finished run and shows its files and what a person
 * still has to do. It writes nothing: the files are copied or downloaded and go through the
 * normal PR and CI path.
 */
export function GraduateHuntButton({ huntId }: { huntId: string }) {
  const [form, setForm] = useState<GraduationForm>(EMPTY_GRADUATION_FORM);
  const { draft, pending, result } = useGraduation(huntId);
  const set = (patch: Partial<GraduationForm>) => setForm((f) => ({ ...f, ...patch }));
  const buttonLabel = (idle: string) => (pending ? "Drafting…" : idle);

  return (
    <Panel className="p-5">
      <section aria-label="Draft a rule">
        <p className="text-sm leading-6 text-fg-muted">
          A draft Sigma rule and its samples, or a draft IOC set of the hashes, addresses and domains the
          matches carry, from this hunt&apos;s newest finished run. Nothing is saved or shipped:
          review the files and open a pull request.
        </p>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <PlatformField form={form} set={set} />
          <Button variant="primary" onClick={() => void draft("sigma", form)} disabled={pending}>
            {buttonLabel("Draft Sigma rule")}
          </Button>
          <Button onClick={() => void draft("ioc", form)} disabled={pending}>
            {buttonLabel("Draft IOC set")}
          </Button>
        </div>
        <BenignLookalikeFields form={form} set={set} />
        {result && !result.ok && <GraduationFailure message={result.message} problems={result.problems} />}
        {result?.ok && <DraftFiles files={result.files} todo={result.todo} />}
      </section>
    </Panel>
  );
}
