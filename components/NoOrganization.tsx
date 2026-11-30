import { Callout } from "@/components/ui/Callout";

/** What a console page shows a signed-in user whose session has no active organization. */
export function NoOrganization() {
  return (
    <div className="max-w-xl">
      <Callout tone="caution" title="No organization selected" role="status">
        Your account is not active in an organization yet. Please contact your administrator.
      </Callout>
    </div>
  );
}
