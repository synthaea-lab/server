/**
 * The Synthaea mark: an S drawn as one signal line on a violet-to-cyan tile, the many sensors'
 * signals made into one reading. `app/icon.svg` and `app/opengraph-image.tsx` draw the same path;
 * change all three together.
 */
export const MARK_PATH = "M21 10.6C19.8 9 18 8 16 8c-2.8 0-5 1.7-5 4s2.2 3.3 5 4 5 1.7 5 4-2.2 4-5 4c-2 0-3.8-1-5-2.6";

export function LogoMark({ size = 24, id = "synthaea-mark" }: { size?: number; id?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" role="img" aria-label="Synthaea">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#8B7CFF" />
          <stop offset="1" stopColor="#22D3EE" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${id})`} />
      <path d={MARK_PATH} fill="none" stroke="#fff" strokeWidth="2.75" strokeLinecap="round" />
    </svg>
  );
}

/** The mark and the name, as the console's header shows them. */
export function Wordmark({ size = 22 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <LogoMark size={size} />
      <span className="text-[15px] font-semibold tracking-tight text-fg">synthaea</span>
    </span>
  );
}
