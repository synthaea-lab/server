import Link from "next/link";

/**
 * Links to the console's entities. A host is named by its hostname wherever one is known, and its
 * id stays in a tooltip; every place that shows a host links to its page.
 */
export function HostLink({ id, hostname }: { id: string; hostname?: string | null }) {
  return (
    <Link href={`/console/hosts/${id}`} title={id} className="font-mono text-xs text-fg underline-offset-2 hover:text-accent hover:underline">
      {hostname ?? id.slice(0, 8)}
    </Link>
  );
}
