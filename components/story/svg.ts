import type { Tone } from "@/lib/ui/tone";

/** The fill and stroke classes of a tone in a diagram, from the same tokens as the badges. */
export const TONE_FILL: Record<Tone, string> = {
  neutral: "fill-fg-subtle",
  accent: "fill-accent",
  info: "fill-info",
  success: "fill-success",
  caution: "fill-caution",
  warning: "fill-warning",
  danger: "fill-danger",
};

/** A label cut to fit a box, with an ellipsis; the full text goes in the node's `<title>`. */
export function fit(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A left-to-right curve from one box's right edge to another's left edge. */
export function curve(x1: number, y1: number, x2: number, y2: number): string {
  const middle = (x1 + x2) / 2;
  return `M${x1},${y1} C${middle},${y1} ${middle},${y2} ${x2},${y2}`;
}
