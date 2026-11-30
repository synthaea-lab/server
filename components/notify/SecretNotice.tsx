import { Callout } from "@/components/ui/Callout";

/** A webhook's signing secret, shown once after it is created or rotated. */
export function SecretNotice({ secret }: { secret: string }) {
  return (
    <Callout tone="caution" title="Signing secret, shown once" role="status">
      <code className="break-all font-mono text-xs">{secret}</code>
    </Callout>
  );
}
