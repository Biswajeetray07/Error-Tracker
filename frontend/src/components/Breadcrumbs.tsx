import { Badge } from "./ui";
import { clockTime, LEVEL_COLORS } from "../lib/format";
import type { Breadcrumb } from "../lib/types";

const CATEGORY_STYLE: Record<string, string> = {
  "ui.click": "bg-violet-50 text-violet-700 ring-violet-200",
  navigation: "bg-sky-50 text-sky-700 ring-sky-200",
  fetch: "bg-amber-50 text-amber-800 ring-amber-200",
  xhr: "bg-amber-50 text-amber-800 ring-amber-200",
  "http.client": "bg-amber-50 text-amber-800 ring-amber-200",
  http: "bg-teal-50 text-teal-700 ring-teal-200",
  console: "bg-slate-100 text-slate-700 ring-slate-200",
};

/** What happened before the error, oldest first, ending with the error itself. */
export function Breadcrumbs({ crumbs, errorAt, errorText }: { crumbs: Breadcrumb[]; errorAt: string; errorText: string }) {
  if (crumbs.length === 0) return <p className="text-sm text-slate-500">No breadcrumbs were recorded before this error.</p>;
  return (
    <ol className="space-y-px font-mono text-xs">
      {crumbs.map((c, i) => (
        <li key={i} className="grid grid-cols-[7rem_6.5rem_1fr] items-baseline gap-2 rounded px-2 py-1 hover:bg-slate-50">
          <span className="text-slate-400">{clockTime(c.timestamp)}</span>
          <span>
            <Badge className={CATEGORY_STYLE[c.category] ?? "bg-slate-100 text-slate-700 ring-slate-200"}>{c.category}</Badge>
          </span>
          <span className={`wrap-break-word ${LEVEL_COLORS[c.level ?? "info"] ?? ""}`}>{c.message ?? JSON.stringify(c.data ?? {})}</span>
        </li>
      ))}
      <li className="grid grid-cols-[7rem_6.5rem_1fr] items-baseline gap-2 rounded bg-red-50 px-2 py-1">
        <span className="text-red-400">{clockTime(errorAt)}</span>
        <span>
          <Badge className="bg-red-100 text-red-700 ring-red-200">error</Badge>
        </span>
        <span className="font-semibold text-red-700">{errorText}</span>
      </li>
    </ol>
  );
}
