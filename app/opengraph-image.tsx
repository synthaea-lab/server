import { socialCard } from "@/components/brand/brand-image";

export const runtime = "nodejs";
export const alt = "Synthaea: open endpoint detection that decides on the device";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return socialCard();
}
