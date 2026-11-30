import { Badge } from "@/components/ui/Badge";
import { caseStatusLabel, caseStatusTone, severityTone } from "@/lib/ui/tone";
import { FLEET_STATUS_LABEL, FLEET_STATUS_TONE } from "@/lib/fleet/view";
import type { FleetStatus } from "@/lib/fleet/health";

/** The badges of the console's domain states, so every page shows a severity the same way. */

export function SeverityBadge({ severity }: { severity: string }) {
  return <Badge tone={severityTone(severity)}>{severity}</Badge>;
}

export function CaseStatusBadge({ status }: { status: string }) {
  return (
    <Badge tone={caseStatusTone(status)} dot>
      {caseStatusLabel(status)}
    </Badge>
  );
}

export function HostStatusBadge({ status }: { status: FleetStatus }) {
  return (
    <Badge tone={FLEET_STATUS_TONE[status]} dot>
      {FLEET_STATUS_LABEL[status]}
    </Badge>
  );
}
