import { requireConsoleTenant } from "@/lib/access/console-session";
import { NoOrganization } from "@/components/NoOrganization";
import { HuntForm } from "@/components/HuntForm";
import { PageHeader } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

export default async function NewHuntPage() {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;

  return (
    <div>
      <PageHeader back={{ href: "/console/hunts", label: "Hunts" }} title="New hunt" description="A saved search, run by hand or on a schedule." />
      <HuntForm />
    </div>
  );
}
