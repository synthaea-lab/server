import type { ReactNode } from "react";
import type { Tone } from "@/lib/ui/tone";
import { TONE_SURFACE } from "./tone-classes";

/**
 * A sentence the reader must not miss: a failure, a warning, a secret shown once. `role` is
 * "alert" for what just went wrong, "status" for a state worth knowing.
 */
export function Callout({
  tone = "neutral",
  title,
  role,
  children,
}: {
  tone?: Tone;
  title?: ReactNode;
  role?: "alert" | "status";
  children: ReactNode;
}) {
  return (
    <div role={role} className={`rounded-lg px-3.5 py-3 text-sm ring-1 ring-inset ${TONE_SURFACE[tone]}`}>
      {title && <p className="font-medium">{title}</p>}
      <div className={`${title ? "mt-1" : ""} leading-6 [&_a]:underline`}>{children}</div>
    </div>
  );
}
