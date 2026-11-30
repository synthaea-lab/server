/** What a console page shows while the server reads its data: the shape of a page, without content. */
export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading" className="animate-pulse">
      <div className="h-6 w-48 rounded bg-raised" />
      <div className="mt-3 h-4 w-96 max-w-full rounded bg-raised/70" />
      <div className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-24 rounded-lg border border-line bg-surface" />
        ))}
      </div>
      <div className="mt-10 h-64 rounded-lg border border-line bg-surface" />
    </div>
  );
}
