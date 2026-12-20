// Formatting helpers. No React here.

export function timeAgo(iso: string | undefined, now: number): string {
  if (!iso) return "-";
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days} d ago` : new Date(iso).toLocaleDateString();
}

export function dateTime(iso: string | undefined): string {
  return iso ? new Date(iso).toLocaleString() : "-";
}

/** 14:03:22.517: log lines and breadcrumbs are often milliseconds apart */
export function clockTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/** Each service keeps one color everywhere (logs, chips). Full class names so Tailwind keeps them. */
const SERVICE_COLORS = [
  "bg-sky-100 text-sky-800 ring-sky-200",
  "bg-violet-100 text-violet-800 ring-violet-200",
  "bg-amber-100 text-amber-800 ring-amber-200",
  "bg-emerald-100 text-emerald-800 ring-emerald-200",
  "bg-rose-100 text-rose-800 ring-rose-200",
  "bg-teal-100 text-teal-800 ring-teal-200",
];

export function serviceColor(service: string | undefined): string {
  if (!service) return "bg-slate-100 text-slate-700 ring-slate-200";
  let hash = 0;
  for (const ch of service) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return SERVICE_COLORS[hash % SERVICE_COLORS.length]!;
}

export const LEVEL_COLORS: Record<string, string> = {
  debug: "text-slate-400",
  info: "text-slate-600",
  warn: "text-amber-700",
  error: "text-red-700",
};

export function plural(n: number, word: string): string {
  return `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
}
