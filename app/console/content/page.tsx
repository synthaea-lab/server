import type { Metadata } from "next";
import { prisma } from "@/lib/prisma";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { loadRings } from "@/lib/content/rings";
import { NoOrganization } from "@/components/NoOrganization";
import { RingPanel } from "@/components/fleet/RingPanel";
import { PageHeader } from "@/components/ui/Page";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Content" };

/** The rule and model content each ring is offered, with halt and roll back for an owner or admin (#803). */
export default async function ContentPage() {
  const caller = await requireConsoleTenant({ withRole: true });
  if ("noOrganization" in caller) return <NoOrganization />;
  const { rings, truncated } = await loadRings(prisma, caller.tenantId);
  return (
    <div>
      <PageHeader
        title="Content"
        description="The rules, IOC feeds and models the agents run, released ring by ring. A ring whose hosts degrade after a release can be halted, or rolled back to the release before."
      />
      <RingPanel rings={rings} truncated={truncated} isAdmin={caller.isAdmin} />
    </div>
  );
}
