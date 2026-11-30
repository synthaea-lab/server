"use client";

import { useState } from "react";
import {
  draftDownloadName,
  graduationBody,
  graduationResult,
  IOC_GRADUATION_BODY,
  type DraftFile,
  type GraduationForm,
  type GraduationResult,
} from "@/lib/hunt/view";
import { isSignInRedirect, SESSION_ENDED_MESSAGE } from "@/lib/access/session-redirect";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { Field, INPUT_CLASS } from "@/components/ui/Field";
import { Panel } from "@/components/ui/Page";

const PLATFORMS: GraduationForm["platform"][] = ["linux", "windows", "macos"];

/**
 * "Draft Sigma rule" and "Draft IOC set" on a hunt (#618, #934, #61's graduation box): asks for
 * the assisted draft of the hunt's newest finished run and shows its files and what a person
 * still has to do. It writes nothing: the files are copied or downloaded and go through the
 * normal PR and CI path.
 */
export function GraduateHuntButton({ huntId }: { huntId: string }) {
  const [form, setForm] = useState<GraduationForm>({
    platform: "linux",
    negativeImage: "",
    negativeCmdline: "",
    negativeNote: "",
  });
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<GraduationResult | null>(null);
  const set = (patch: Partial<GraduationForm>) => setForm((f) => ({ ...f, ...patch }));

  async function handleClick(kind: "sigma" | "ioc") {
    setResult(null);
    const request = kind === "ioc" ? { ok: true as const, body: IOC_GRADUATION_BODY } : graduationBody(form);
    if (!request.ok) {
      setResult({ ok: false, message: request.message, problems: [] });
      return;
    }
    setPending(true);
    try {
      const res = await fetch(`/api/hunts/${huntId}/graduate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request.body),
      });
      if (isSignInRedirect(res)) {
        setResult({ ok: false, message: SESSION_ENDED_MESSAGE, problems: [] });
        return;
      }
      setResult(graduationResult(res.status, await res.json().catch(() => null)));
    } catch {
      setResult({ ok: false, message: "The request did not reach the server", problems: [] });
    } finally {
      setPending(false);
    }
  }

  function download(file: DraftFile) {
    const url = URL.createObjectURL(new Blob([file.content], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = draftDownloadName(file.path);
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Panel className="p-5">
      <section aria-label="Draft a rule">
        <p className="text-sm leading-6 text-fg-muted">
          A draft Sigma rule and its samples, or a draft IOC set of the hashes, addresses and domains the
          matches carry, from this hunt&apos;s newest finished run. Nothing is saved or shipped:
          review the files and open a pull request.
        </p>
        <div className="mt-4 flex flex-wrap items-end gap-3">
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
          <Button variant="primary" onClick={() => handleClick("sigma")} disabled={pending}>
            {pending ? "Drafting…" : "Draft Sigma rule"}
          </Button>
          <Button onClick={() => handleClick("ioc")} disabled={pending}>
            {pending ? "Drafting…" : "Draft IOC set"}
          </Button>
        </div>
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
        {result && !result.ok && (
          <div className="mt-4">
            <Callout tone="danger" role="alert">
              <p>{result.message}</p>
              {result.problems.length > 0 && (
                <ul className="mt-1 list-disc pl-5">
                  {result.problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              )}
            </Callout>
          </div>
        )}
        {result?.ok && <DraftFiles files={result.files} todo={result.todo} onDownload={download} />}
      </section>
    </Panel>
  );
}

/** The draft's files, each to copy or download, and what a person still has to do. */
function DraftFiles({ files, todo, onDownload }: { files: DraftFile[]; todo: string[]; onDownload: (file: DraftFile) => void }) {
  return (
    <div className="mt-5 space-y-4">
      {files.map((file) => (
        <div key={file.path} className="overflow-hidden rounded-lg border border-line">
          <div className="flex items-center justify-between gap-3 border-b border-line bg-raised/60 px-3 py-2">
            <code className="truncate font-mono text-xs text-fg">{file.path}</code>
            <span className="flex gap-1">
              <Button size="sm" variant="ghost" onClick={() => navigator.clipboard?.writeText(file.content)}>
                Copy
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onDownload(file)}>
                Download
              </Button>
            </span>
          </div>
          <pre className="max-h-80 overflow-auto bg-canvas p-3 font-mono text-xs leading-5 text-fg-muted">{file.content}</pre>
        </div>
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
