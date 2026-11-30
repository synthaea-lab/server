"use client";

import { draftDownloadName, type DraftFile, type GraduationForm } from "@/lib/hunt/view";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { Field, INPUT_CLASS } from "@/components/ui/Field";

const PLATFORMS: GraduationForm["platform"][] = ["linux", "windows", "macos"];

/** The graduation form and the setter that merges a change into it. */
export type GraduationFieldsProps = {
  form: GraduationForm;
  set: (patch: Partial<GraduationForm>) => void;
};

/** The platform the drafted Sigma rule is for. */
export function PlatformField({ form, set }: GraduationFieldsProps) {
  return (
    <Field label="Platform" htmlFor="graduate-platform">
      <select
        id="graduate-platform"
        className={INPUT_CLASS}
        value={form.platform}
        onChange={(e) => set({ platform: e.target.value as GraduationForm["platform"] })}
      >
        {PLATFORMS.map((p) => (
          <option key={p} value={p}>
            {p}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** The optional benign lookalike the drafted rule must not fire on. */
export function BenignLookalikeFields({ form, set }: GraduationFieldsProps) {
  return (
    <details className="mt-4 text-sm text-fg-muted">
      <summary className="cursor-pointer select-none text-xs font-medium text-fg-subtle hover:text-fg">A benign lookalike that must not fire (optional)</summary>
      <p className="mt-2 text-xs text-fg-subtle">Needed when the hunt has no text to derive one from. Give both fields or neither.</p>
      <div className="mt-3 grid gap-4 sm:grid-cols-3">
        <Field label="Image" htmlFor="graduate-image">
          <input id="graduate-image" className={`${INPUT_CLASS} font-mono`} value={form.negativeImage} onChange={(e) => set({ negativeImage: e.target.value })} />
        </Field>
        <Field label="Command line" htmlFor="graduate-cmdline">
          <input id="graduate-cmdline" className={`${INPUT_CLASS} font-mono`} value={form.negativeCmdline} onChange={(e) => set({ negativeCmdline: e.target.value })} />
        </Field>
        <Field label="Note" htmlFor="graduate-note">
          <input id="graduate-note" className={INPUT_CLASS} value={form.negativeNote} onChange={(e) => set({ negativeNote: e.target.value })} />
        </Field>
      </div>
    </details>
  );
}

/** Why no draft came back, with the server's list of problems when it gave one. */
export function GraduationFailure({ message, problems }: { message: string; problems: string[] }) {
  return (
    <div className="mt-4">
      <Callout tone="danger" role="alert">
        <p>{message}</p>
        {problems.length > 0 && (
          <ul className="mt-1 list-disc pl-5">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
      </Callout>
    </div>
  );
}

/** Saves one draft file under its own name, through a throwaway object URL. */
function downloadDraftFile(file: DraftFile) {
  const url = URL.createObjectURL(new Blob([file.content], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = draftDownloadName(file.path);
  link.click();
  URL.revokeObjectURL(url);
}

/** The draft's files, each to copy or download, and what a person still has to do. */
export function DraftFiles({ files, todo }: { files: DraftFile[]; todo: string[] }) {
  return (
    <div className="mt-5 space-y-4">
      {files.map((file) => (
        <DraftFileView key={file.path} file={file} />
      ))}
      {todo.length > 0 && (
        <Callout tone="info" title="Still to do by a person">
          <ul className="list-disc pl-5">
            {todo.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </Callout>
      )}
    </div>
  );
}

function DraftFileView({ file }: { file: DraftFile }) {
  return (
    <div className="overflow-hidden rounded-lg border border-line">
      <div className="flex items-center justify-between gap-3 border-b border-line bg-raised/60 px-3 py-2">
        <code className="truncate font-mono text-xs text-fg">{file.path}</code>
        <span className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => navigator.clipboard?.writeText(file.content)}>
            Copy
          </Button>
          <Button size="sm" variant="ghost" onClick={() => downloadDraftFile(file)}>
            Download
          </Button>
        </span>
      </div>
      <pre className="max-h-80 overflow-auto bg-canvas p-3 font-mono text-xs leading-5 text-fg-muted">{file.content}</pre>
    </div>
  );
}
