import type { DayCount } from "../lib/stats";
import { cn } from "../lib/utils";
import { Skeleton } from "./ui";

const dayLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

/**
 * Errors per day as bars (plain HTML: no chart library to download). Today is the solid bar;
 * hover a bar for its date and count.
 */
export function EventsChart({ days, height = "h-24" }: { days: DayCount[] | undefined; height?: string }) {
  if (!days) return <Skeleton className={cn("w-full rounded-lg", height)} />;
  const max = Math.max(1, ...days.map((d) => d.events));
  const middle = days[Math.floor(days.length / 2)];

  return (
    <div>
      <div className={cn("flex items-end gap-[3px]", height)} role="img" aria-label={`Errors per day, last ${days.length} days`}>
        {days.map((d, i) => {
          const today = i === days.length - 1;
          return (
            <div key={d.day} className="group relative flex h-full flex-1 items-end">
              <div
                className={cn(
                  "w-full rounded-[3px] transition-colors",
                  d.events === 0 ? "bg-border" : today ? "bg-brand" : "bg-brand/35 group-hover:bg-brand/70",
                )}
                style={{ height: d.events === 0 ? 2 : `${Math.max(6, (d.events / max) * 100)}%` }}
              />
              {/* Tooltip */}
              <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 hidden -translate-x-1/2 rounded-md border border-border bg-popover px-2 py-1 text-xs whitespace-nowrap shadow-md group-hover:block">
                <span className="font-medium text-foreground tabular-nums">{d.events.toLocaleString()}</span>
                <span className="text-muted-foreground"> · {dayLabel(d.day)}</span>
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex justify-between text-[11px] text-faint">
        <span>{dayLabel(days[0]!.day)}</span>
        {middle && <span className="hidden sm:inline">{dayLabel(middle.day)}</span>}
        <span>Today</span>
      </div>
    </div>
  );
}
