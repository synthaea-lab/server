import type { SearchPage } from "@/lib/hunt/search";
import { searchHref, type SearchParams } from "@/lib/hunt/search-form";
import { SearchResults } from "@/components/SearchResults";

/** A page of search results, linking to the next older page of the same search when there is one. */
export function PagedSearchResults({ page, searchParams }: { page: SearchPage; searchParams: SearchParams }) {
  return <SearchResults page={page} olderHref={page.nextCursor ? searchHref(searchParams, page.nextCursor) : null} />;
}
