import type { ReactNode } from "react";
import type { Tone } from "@/lib/ui/tone";
import { TONE_DOT, TONE_SURFACE } from "./tone-classes";

/** A short state label ("high", "Degraded", "Done"); `dot` leads it with a status dot. */
export function Badge({ tone = "neutral", dot = false, children }: { tone?: Tone; dot?: boolean; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset ${TONE_SURFACE[tone]}`}
    >
      {dot && <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${TONE_DOT[tone]}`} />}
      {children}
    </span>
  );
}

/** A status dot alone, for a dense row where the label is in the next cell. */
export function Dot({ tone }: { tone: Tone }) {
  return <span aria-hidden className={`inline-block h-2 w-2 shrink-0 rounded-full ${TONE_DOT[tone]}`} />;
}
