import { useState } from "react";
import type { Frame } from "../lib/types";

/**
 * Innermost frame first. The app's own frames (inApp) are shown with their
 * source lines, the crashing line highlighted; library / runtime frames are
 * folded into "N more frames" groups.
 */
export function StackTrace({ frames }: { frames: Frame[] }) {
  if (frames.length === 0) return <p className="text-sm text-slate-500">No stack trace was sent with this event.</p>;

  // Consecutive non-app frames are grouped so the app's code stays visible
  const groups: { inApp: boolean; frames: { frame: Frame; index: number }[] }[] = [];
  frames.forEach((frame, index) => {
    const last = groups[groups.length - 1];
    if (last && last.inApp === frame.inApp && !frame.inApp) last.frames.push({ frame, index });
    else groups.push({ inApp: frame.inApp, frames: [{ frame, index }] });
  });
  const firstInApp = frames.findIndex((f) => f.inApp);

  return (
    <ol className="divide-y divide-slate-100 overflow-hidden rounded-md border border-slate-200">
      {groups.map((group) =>
        group.inApp ? (
          group.frames.map(({ frame, index }) => <FrameRow key={index} frame={frame} defaultOpen={index === firstInApp} />)
        ) : (
          <LibraryFrames key={group.frames[0]!.index} frames={group.frames.map((f) => f.frame)} />
        ),
      )}
    </ol>
  );
}

function location(frame: Frame) {
  return `${frame.file ?? "<unknown>"}${frame.line ? `:${frame.line}` : ""}${frame.column ? `:${frame.column}` : ""}`;
}

function FrameRow({ frame, defaultOpen }: { frame: Frame; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const hasContext = !!frame.context?.length && !!frame.contextStart;

  return (
    <li className="bg-white">
      <button
        type="button"
        onClick={() => hasContext && setOpen(!open)}
        className={`flex w-full items-center gap-2 px-3 py-2 text-left font-mono text-xs ${hasContext ? "hover:bg-slate-50" : "cursor-default"}`}
      >
        <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-indigo-700">app</span>
        <span className="font-semibold text-slate-900">{frame.function ?? "<anonymous>"}</span>
        <span className="truncate text-slate-500">{location(frame)}</span>
        {hasContext && <span className="ml-auto text-slate-400">{open ? "▾" : "▸"}</span>}
      </button>
      {open && hasContext && (
        <pre className="overflow-x-auto bg-slate-900 py-2 font-mono text-xs leading-5 text-slate-300">
          {frame.context!.map((code, i) => {
            const lineNo = frame.contextStart! + i;
            const crashing = lineNo === frame.line;
            return (
              <div key={lineNo} className={`flex px-3 ${crashing ? "bg-red-500/25 text-white" : ""}`}>
                <span className="mr-4 w-10 shrink-0 select-none text-right text-slate-500">{lineNo}</span>
                <span className="whitespace-pre">{code || " "}</span>
              </div>
            );
          })}
        </pre>
      )}
    </li>
  );
}

function LibraryFrames({ frames }: { frames: Frame[] }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="bg-slate-50">
      <button type="button" onClick={() => setOpen(!open)} className="w-full px-3 py-1.5 text-left text-xs text-slate-500 hover:text-slate-800">
        {open ? "▾" : "▸"} {frames.length} library / runtime frame{frames.length === 1 ? "" : "s"}
      </button>
      {open && (
        <ul className="pb-2">
          {frames.map((frame, i) => (
            <li key={i} className="px-3 py-0.5 pl-7 font-mono text-xs text-slate-500">
              {frame.function ?? "<anonymous>"} <span className="text-slate-400">{location(frame)}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
