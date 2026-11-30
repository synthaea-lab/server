import { db } from "@/lib/db";
import { findTenantHunt } from "@/lib/hunt/store";
import { requireConsoleTenant } from "@/lib/access/console-session";
import { NoOrganization } from "@/components/NoOrganization";
import { huntQueryIsValid, huntToFormValues } from "@/lib/hunt/form";
import { HuntForm } from "@/components/HuntForm";
import { PageHeader } from "@/components/ui/Page";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function EditHuntPage({ params }: { params: { id: string } }) {
  const caller = await requireConsoleTenant();
  if ("noOrganization" in caller) return <NoOrganization />;
  const { tenantId } = caller;

  // Scoped to the session's tenant: another tenant's hunt is a 404, never its contents.
  const hunt = await findTenantHunt(db, tenantId, params.id);
  if (!hunt) notFound();

  return (
    <div>
      <PageHeader back={{ href: `/console/hunts/${hunt.id}`, label: hunt.name }} title="Edit hunt" />
      <HuntForm huntId={hunt.id} initial={huntToFormValues(hunt)} queryInvalid={!huntQueryIsValid(hunt.query)} />
    </div>
  );
}
