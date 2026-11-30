import { Callout } from "@/components/ui/Callout";

/** Why a search has no results, above where they would be. */
export function SearchProblemCallout({ message }: { message: string }) {
  return (
    <div className="mb-6">
      <Callout tone="danger" role="alert">
        {message}
      </Callout>
    </div>
  );
}
