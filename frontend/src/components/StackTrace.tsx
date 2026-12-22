import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { cn } from "../lib/utils";
import type { Frame } from "../lib/types";

/**
 * Innermost frame first. The app's own frames (inApp) are shown with their
 * source lines, the crashing line highlighted; library / runtime frames are
 * folded into "N more frames" groups.
 */
export function StackTrace({ frames }: { frames: Frame[] }) {
  if (frames.length === 0) return <p className="text-sm text-muted-foreground">No stack trace was sent with this event.</p>;

  // Consecutive non-app frames are grouped so the app's code stays visible
  const groups: { inApp: boolean; frames: { frame: Frame; index: number }[] }[] = [];
  frames.forEach((frame, index) => {
    const last = groups[groups.length - 1];
    if (last && last.inApp === frame.inApp && !frame.inApp) last.frames.push({ frame, index });
    else groups.push({ inApp: frame.inApp, frames: [{ frame, index }] });
  });
  const firstInApp = frames.findIndex((f) => f.inApp);

  return (
    <ol className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border">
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
    <li className="bg-card">
      <button
        type="button"
        onClick={() => hasContext && setOpen(!open)}
        className={cn("flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left font-mono text-xs transition-colors", hasContext ? "hover:bg-muted/50" : "cursor-default")}
        aria-expanded={hasContext ? open : undefined}
      >
        <span className="rounded bg-brand/10 px-1.5 py-0.5 text-[10px] font-semibold text-brand uppercase ring-1 ring-brand/20 ring-inset">app</span>
        <span className="font-semibold text-foreground">{frame.function ?? "<anonymous>"}</span>
        <span className="truncate text-muted-foreground">{location(frame)}</span>
        {hasContext && <ChevronRight className={cn("ml-auto h-4 w-4 shrink-0 text-faint transition-transform duration-200", open && "rotate-90")} aria-hidden />}
      </button>
      {open && hasContext && (
        <pre className="animate-fade-in overflow-x-auto bg-code py-2.5 font-mono text-xs leading-5 text-code-foreground/80">
          {frame.context!.map((code, i) => {
            const lineNo = frame.contextStart! + i;
            const crashing = lineNo === frame.line;
            return (
              <div key={lineNo} className={cn("flex px-3.5", crashing && "bg-red-500/20 text-white shadow-[inset_2px_0_0_#f87171]")}>
                <span className={cn("mr-4 w-10 shrink-0 text-right select-none", crashing ? "text-red-300" : "text-zinc-500")}>{lineNo}</span>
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
    <li className="bg-muted/40">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronRight className={cn("h-3.5 w-3.5 shrink-0 transition-transform duration-200", open && "rotate-90")} aria-hidden />
        {frames.length} library / runtime frame{frames.length === 1 ? "" : "s"}
      </button>
      {open && (
        <ul className="pb-2">
          {frames.map((frame, i) => (
            <li key={i} className="px-3.5 py-0.5 pl-9 font-mono text-xs text-muted-foreground">
              {frame.function ?? "<anonymous>"} <span className="text-faint">{location(frame)}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
