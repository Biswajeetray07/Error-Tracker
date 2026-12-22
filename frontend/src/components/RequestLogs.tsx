import { Fragment, useState } from "react";
import { Badge, Segmented } from "./ui";
import { clockTime, LEVEL_COLORS, serviceColor } from "../lib/format";
import type { EventContext, LogLine } from "../lib/types";

/**
 * The logs around a crash:
 * - "This request": every line with the event's request ID, from EVERY
 *   service, in time order, with a marker where the crash happened.
 * - "Before the crash": the crashing service's last lines (also useful when
 *   there is no request ID, e.g. a background job).
 */
export function RequestLogs({ context, crashedAt, crashService }: { context: EventContext; crashedAt: string; crashService?: string }) {
  const hasRequest = context.requestLogs.length > 0;
  const [tab, setTab] = useState<"request" | "recent">(hasRequest ? "request" : "recent");
  const lines = tab === "request" ? context.requestLogs : context.recentLogs;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          label="Which logs"
          value={tab}
          onChange={setTab}
          options={[
            { value: "request", label: `This request (${context.requestLogs.length})` },
            { value: "recent", label: `${crashService ?? "Service"} before the crash (${context.recentLogs.length})` },
          ]}
        />
        {tab === "request" && context.services.length > 0 && (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            Services:
            {context.services.map((s) => (
              <Badge key={s} className={serviceColor(s)}>
                {s}
              </Badge>
            ))}
          </span>
        )}
      </div>

      {lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {tab === "request"
            ? context.event.requestId
              ? "No log lines were sent for this request."
              : "This event has no request ID, so there is no request to follow. See the other tab."
            : "No log lines from this service in the 5 minutes before the crash."}
        </p>
      ) : (
        <LogTable lines={lines} crashedAt={crashedAt} />
      )}
    </div>
  );
}

function LogTable({ lines, crashedAt }: { lines: LogLine[]; crashedAt: string }) {
  const crashTime = new Date(crashedAt).getTime();
  // Where the crash marker goes: before the first line logged after the crash
  const markerIndex = lines.findIndex((l) => new Date(l.timestamp).getTime() > crashTime);

  const marker = (
    <li className="my-1 flex items-center gap-2 bg-danger/5 px-3 py-1 text-xs font-semibold text-danger">
      <span className="h-px flex-1 bg-danger/40" />
      crash here ({clockTime(crashedAt)})
      <span className="h-px flex-1 bg-danger/40" />
    </li>
  );

  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-card">
    <ol className="max-h-[28rem] min-w-[36rem] overflow-y-auto py-1.5 font-mono text-xs">
      {lines.map((l, i) => (
        <Fragment key={l._id}>
          {i === markerIndex && marker}
          <li className="grid grid-cols-[6.5rem_auto_3rem_minmax(0,1fr)] items-baseline gap-2.5 px-3 py-1 transition-colors hover:bg-muted/50">
            <span className="text-faint">{clockTime(l.timestamp)}</span>
            <span>
              <Badge className={serviceColor(l.service)}>{l.service ?? "?"}</Badge>
            </span>
            <span className={`uppercase ${LEVEL_COLORS[l.level] ?? ""}`}>{l.level}</span>
            <span className={`wrap-break-word ${LEVEL_COLORS[l.level] ?? ""}`}>{l.message}</span>
          </li>
        </Fragment>
      ))}
      {markerIndex === -1 && marker}
    </ol>
    </div>
  );
}
