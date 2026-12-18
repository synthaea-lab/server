import type {
  MlCalibrationHealth,
  MlCalibrationObservability,
  MlModelCalibrationStatus,
} from "@/lib/content/ml-site-observability";
import type { Tone } from "@/lib/ui/tone";
import { formatTime } from "@/lib/ui/time";
import { Badge } from "@/components/ui/Badge";
import { Footnote, Panel, Section } from "@/components/ui/Page";
import { MlCalibrationControls } from "@/components/fleet/MlCalibrationControls";

const HEALTH_TONE: Record<MlCalibrationHealth, Tone> = {
  healthy: "success",
  drifted: "warning",
  expiring: "caution",
  expired: "danger",
  pending: "info",
  held: "neutral",
};

const HEALTH_LABEL: Record<MlCalibrationHealth, string> = {
  healthy: "Healthy",
  drifted: "Drifted",
  expiring: "Expiring soon",
  expired: "Expired",
  pending: "Pending",
  held: "Held",
};

function fmtThreshold(value: number | null): string {
  return value === null ? "—" : value.toFixed(4);
}

function fmtDelta(value: number | null): string {
  if (value === null) return "—";
  return `${value >= 0 ? "+" : ""}${value.toFixed(4)}`;
}

function ThresholdMetrics({ model: m }: { model: MlModelCalibrationStatus }) {
  return (
    <dl className="grid grid-cols-3 gap-2 border-t border-line pt-3 text-xs">
      <div>
        <dt className="text-fg-subtle">Active threshold</dt>
        <dd className="mt-0.5 font-mono text-sm font-medium text-fg">{fmtThreshold(m.activeThreshold)}</dd>
      </div>
      <div>
        <dt className="text-fg-subtle">Shipped default</dt>
        <dd className="mt-0.5 font-mono text-sm text-fg-muted">{fmtThreshold(m.defaultThreshold)}</dd>
      </div>
      <div>
        <dt className="text-fg-subtle">Drift (Δ)</dt>
        <dd className="mt-0.5 font-mono text-sm text-fg-muted">{fmtDelta(m.deltaFromDefault)}</dd>
      </div>
    </dl>
  );
}

function ModelCalibrationCard({
  model: m,
  retentionDays,
  isAdmin,
}: {
  model: MlModelCalibrationStatus;
  retentionDays: number;
  isAdmin: boolean;
}) {
  return (
    <Panel className="flex flex-col gap-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-mono text-sm font-medium text-fg">{m.modelFamily}</p>
          <p className="font-mono text-xs text-fg-subtle">v{m.modelVersion}</p>
        </div>
        <Badge tone={HEALTH_TONE[m.status]} dot>
          {HEALTH_LABEL[m.status]}
        </Badge>
      </div>
      <ThresholdMetrics model={m} />
      <div className="space-y-1 text-xs text-fg-muted">
        <p>
          Coverage: <span className="font-medium text-fg">{m.hostsCovered}</span> host
          {m.hostsCovered === 1 ? "" : "s"},{" "}
          <span className="font-medium text-fg">{m.processCount.toLocaleString("en-US")}</span> process
          {m.processCount === 1 ? "" : "es"}
        </p>
        <p className="text-fg-subtle">
          {retentionDays}-day buffer: {m.recentSampleCount.toLocaleString("en-US")} sample
          {m.recentSampleCount === 1 ? "" : "s"} across {m.recentHostCount} host
          {m.recentHostCount === 1 ? "" : "s"}
        </p>
        {m.calibratedAt && m.expiresAt && (
          <p className="text-fg-subtle">
            Calibrated {formatTime(new Date(m.calibratedAt))} · expires {formatTime(new Date(m.expiresAt))}
          </p>
        )}
      </div>
      {m.alerts.length > 0 && (
        <ul className="space-y-1 rounded-md border border-line bg-surface/60 px-3 py-2 text-xs text-fg-muted">
          {m.alerts.map((msg) => (
            <li key={msg}>{msg}</li>
          ))}
        </ul>
      )}
      {isAdmin && (
        <MlCalibrationControls
          modelFamily={m.modelFamily}
          modelVersion={m.modelVersion}
          hasActiveThreshold={m.activeThreshold !== null}
        />
      )}
    </Panel>
  );
}

/** Per-tenant ML site calibration & drift panel rendered on the Content page. */
export function MlCalibrationPanel({
  data,
  loadError = false,
  isAdmin = false,
}: {
  data: MlCalibrationObservability | null;
  loadError?: boolean;
  isAdmin?: boolean;
}) {
  return (
    <Section
      title="ML site calibration & drift"
      description="Active per-site ML anomaly thresholds compared against shipped model defaults, host and process coverage, and manifest expiration."
      label="ML site calibration and drift"
    >
      {loadError || !data ? (
        <Panel className="p-4">
          <p className="text-sm text-fg-muted">
            ML calibration telemetry is temporarily unavailable. Ring controls above remain unaffected.
          </p>
        </Panel>
      ) : data.models.length === 0 ? (
        <Panel className="p-4">
          <p className="text-sm text-fg-muted">
            No ML score samples or site calibrations have been recorded for this tenant yet.
          </p>
        </Panel>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {data.models.map((m) => (
            <ModelCalibrationCard
              key={`${m.modelFamily}:${m.modelVersion}`}
              model={m}
              retentionDays={data.retentionDays}
              isAdmin={isAdmin}
            />
          ))}
        </div>
      )}
      {data && (
        <Footnote>
          Drift alert threshold: |Δ| ≥ {data.driftAlertDelta.toFixed(3)}. Signed site manifests
          expire after {data.ttlDays} days; expired manifests are rejected on agent startup and
          re-sync until recalibrated.
        </Footnote>
      )}
    </Section>
  );
}
