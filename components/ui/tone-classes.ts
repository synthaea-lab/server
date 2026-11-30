import type { Tone } from "@/lib/ui/tone";

/** The tinted surface of a badge or a callout in each tone. */
export const TONE_SURFACE: Record<Tone, string> = {
  neutral: "bg-fg/[0.06] text-fg-muted ring-fg/10",
  accent: "bg-accent/10 text-accent ring-accent/25",
  info: "bg-info/10 text-info ring-info/25",
  success: "bg-success/10 text-success ring-success/25",
  caution: "bg-caution/10 text-caution ring-caution/25",
  warning: "bg-warning/10 text-warning ring-warning/25",
  danger: "bg-danger/10 text-danger ring-danger/25",
};

/** The solid dot of a status in each tone. */
export const TONE_DOT: Record<Tone, string> = {
  neutral: "bg-fg-subtle",
  accent: "bg-accent",
  info: "bg-info",
  success: "bg-success",
  caution: "bg-caution",
  warning: "bg-warning",
  danger: "bg-danger",
};
