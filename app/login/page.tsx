import type { Metadata } from "next";
import { LogoMark, Wordmark } from "@/components/brand/Logo";
import { SignInForm } from "@/components/SignInForm";

export const metadata: Metadata = { title: "Sign in" };

const PROOF_POINTS = [
  { title: "Decides on the device", body: "Rules and models run in the agent, so a host keeps its protection offline." },
  { title: "Evidence, not just alerts", body: "Every case carries the detections, the fleet prevalence and the events behind it." },
  { title: "Open by design", body: "Apache-2.0 agent, server and content. Read every rule that judges your fleet." },
];

export default function LoginPage() {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      <aside className="relative hidden overflow-hidden border-r border-line bg-surface lg:flex lg:flex-col lg:justify-between lg:p-12">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 [background-image:linear-gradient(rgb(var(--fg)/0.04)_1px,transparent_1px),linear-gradient(90deg,rgb(var(--fg)/0.04)_1px,transparent_1px)] [background-size:40px_40px] [mask-image:radial-gradient(ellipse_at_top_left,black,transparent_70%)]"
        />
        <div aria-hidden className="pointer-events-none absolute -right-32 -top-32 h-96 w-96 rounded-full bg-accent/25 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-40 right-10 h-80 w-80 rounded-full bg-signal/15 blur-3xl" />
        <div className="relative">
          <Wordmark size={26} />
        </div>
        <div className="relative max-w-md">
          <h1 className="text-3xl font-semibold leading-tight tracking-tight text-fg text-balance">
            Open endpoint detection that decides on the device.
          </h1>
          <ul className="mt-10 space-y-6">
            {PROOF_POINTS.map((point) => (
              <li key={point.title} className="flex gap-3">
                <span aria-hidden className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                <div>
                  <p className="text-sm font-medium text-fg">{point.title}</p>
                  <p className="mt-1 text-sm leading-6 text-fg-muted">{point.body}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <p className="relative font-mono text-xs text-fg-subtle">process · file · network · registry · identity</p>
      </aside>

      <main className="flex items-center justify-center px-6 py-16">
        <div className="w-full max-w-sm">
          <div className="lg:hidden">
            <LogoMark size={36} />
          </div>
          <h2 className="mt-6 text-xl font-semibold tracking-tight text-fg lg:mt-0">Sign in to the console</h2>
          <p className="mt-1.5 text-sm text-fg-muted">Use the account your organization&apos;s administrator created for you.</p>
          <SignInForm />
        </div>
      </main>
    </div>
  );
}
