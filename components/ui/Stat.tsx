import Link from "next/link";
import type { ReactNode } from "react";
import type { Tone } from "@/lib/ui/tone";
import { Dot } from "./Badge";

/** One number of an overview: what it counts, the number, and where to look at it. */
export function Stat({
  label,
  value,
  tone,
  detail,
  href,
}: {
  label: string;
  value: ReactNode;
  tone?: Tone;
  detail?: ReactNode;
  href?: string;
}) {
  const body = (
    <>
      <p className="flex items-center gap-2 text-xs font-medium text-fg-muted">
        {tone && <Dot tone={tone} />}
        {label}
      </p>
      <p className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-fg">{value}</p>
      {detail && <p className="mt-1 text-xs text-fg-subtle">{detail}</p>}
    </>
  );
  const frame = "block rounded-lg border border-line bg-surface p-4 shadow-panel";
  return href ? (
    <Link href={href} className={`${frame} transition-colors hover:border-line-strong hover:bg-raised/50`}>
      {body}
    </Link>
  ) : (
    <div className={frame}>{body}</div>
  );
}
