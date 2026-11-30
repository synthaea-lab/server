import { redirect } from "next/navigation";
import { fleetView, fleetViewHref } from "@/lib/fleet/view";

/**
 * The fleet page's old address: links already sent in notifications and bookmarks point here.
 * The hosts directory took its views, the content page its rings.
 */
export default function FleetHealthMoved({ searchParams }: { searchParams: { view?: string | string[] } }) {
  redirect(searchParams.view === "rings" ? "/console/content" : fleetViewHref(fleetView(searchParams.view)));
}
