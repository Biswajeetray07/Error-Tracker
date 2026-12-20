import { Fragment, useState } from "react";
import { Badge } from "./ui";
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

  const tabClass = (active: boolean) =>
    `rounded px-2.5 py-1 text-xs font-medium ${active ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"}`;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-md bg-slate-100 p-0.5">
          <button type="button" className={tabClass(tab === "request")} onClick={() => setTab("request")}>
            This request ({context.requestLogs.length})
          </button>
          <button type="button" className={tabClass(tab === "recent")} onClick={() => setTab("recent")}>
            {crashService ?? "Service"} before the crash ({context.recentLogs.length})
          </button>
        </div>
        {tab === "request" && context.services.length > 0 && (
          <span className="flex items-center gap-1.5 text-xs text-slate-500">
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
        <p className="text-sm text-slate-500">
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
    <li className="flex items-center gap-2 px-2 py-1 text-xs font-semibold text-red-700">
      <span className="h-px flex-1 bg-red-300" />
      crash here ({clockTime(crashedAt)})
      <span className="h-px flex-1 bg-red-300" />
    </li>
  );

  return (
    <ol className="max-h-[28rem] overflow-y-auto rounded-md border border-slate-200 bg-white py-1 font-mono text-xs">
      {lines.map((l, i) => (
        <Fragment key={l._id}>
          {i === markerIndex && marker}
          <li className="grid grid-cols-[7rem_auto_3rem_1fr] items-baseline gap-2 px-2 py-0.5 hover:bg-slate-50">
            <span className="text-slate-400">{clockTime(l.timestamp)}</span>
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
  );
}
