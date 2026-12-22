import { Badge } from "./ui";
import { clockTime, LEVEL_COLORS } from "../lib/format";
import type { Breadcrumb } from "../lib/types";

const CATEGORY_STYLE: Record<string, string> = {
  "ui.click": "bg-brand/10 text-brand ring-brand/30",
  navigation: "bg-info/10 text-info ring-info/30",
  fetch: "bg-warning/10 text-warning ring-warning/30",
  xhr: "bg-warning/10 text-warning ring-warning/30",
  "http.client": "bg-warning/10 text-warning ring-warning/30",
  http: "bg-brand/10 text-brand ring-brand/30",
  console: "bg-muted text-foreground/80 ring-border",
};

/** What happened before the error, oldest first, ending with the error itself. */
export function Breadcrumbs({ crumbs, errorAt, errorText }: { crumbs: Breadcrumb[]; errorAt: string; errorText: string }) {
  if (crumbs.length === 0) return <p className="text-sm text-muted-foreground">No breadcrumbs were recorded before this error.</p>;
  return (
    <ol className="relative space-y-px font-mono text-xs before:absolute before:top-3 before:bottom-3 before:left-[0.6875rem] before:w-px before:bg-border">
      {crumbs.map((c, i) => (
        <li
          key={i}
          className="relative grid grid-cols-[1.5rem_5.5rem_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1 rounded-md py-1.5 pr-2 transition-colors hover:bg-muted/50 sm:grid-cols-[1.5rem_6.5rem_6.5rem_minmax(0,1fr)]"
        >
          <span className="relative top-px mx-auto h-2 w-2 rounded-full bg-card ring-2 ring-border" aria-hidden />
          <span className="text-faint">{clockTime(c.timestamp)}</span>
          <span>
            <Badge className={CATEGORY_STYLE[c.category] ?? "bg-muted text-foreground/80 ring-border"}>{c.category}</Badge>
          </span>
          <span className={`col-span-2 wrap-break-word sm:col-span-1 col-start-2 sm:col-start-auto ${LEVEL_COLORS[c.level ?? "info"] ?? ""}`}>{c.message ?? JSON.stringify(c.data ?? {})}</span>
        </li>
      ))}
      <li className="relative grid grid-cols-[1.5rem_5.5rem_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1 rounded-md bg-danger/10 py-1.5 pr-2 sm:grid-cols-[1.5rem_6.5rem_6.5rem_minmax(0,1fr)]">
        <span className="relative top-px mx-auto h-2 w-2 rounded-full bg-danger ring-4 ring-danger/20" aria-hidden />
        <span className="text-danger">{clockTime(errorAt)}</span>
        <span>
          <Badge className="bg-danger/15 text-danger ring-danger/30">error</Badge>
        </span>
        <span className="col-span-2 col-start-2 font-semibold wrap-break-word text-danger sm:col-span-1 sm:col-start-auto">{errorText}</span>
      </li>
    </ol>
  );
}
