import { redirect } from "next/navigation";

/** Fleet cases are rows of the case queue now; the old list's address opens the queue. */
export default function FleetCasesMoved() {
  redirect("/console/cases");
}
