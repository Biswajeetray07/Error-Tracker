/** The Tracewise mark (a trace line; same as public/favicon.svg) and name */
export function Logo({ withName = true }: { withName?: boolean }) {
  return (
    <span className="flex items-center gap-2 font-semibold tracking-tight text-foreground">
      <svg viewBox="0 0 32 32" className="h-7 w-7 shrink-0" aria-hidden>
        <rect width="32" height="32" rx="8" className="fill-primary" />
        <path d="M6 17h5l2.5-6 4 11 2.5-5H26" fill="none" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="stroke-primary-foreground" />
      </svg>
      {withName && "Tracewise"}
    </span>
  );
}
