import { useCallback, useEffect, useRef, useState } from "react";
import { openStream } from "./api";

/** Mirrors backend/src/live/channel.ts */
export type LiveKind = "new" | "event" | "ai" | "fix";
export interface LiveIssue {
  id: string;
  kinds: LiveKind[];
}
export type LiveListener = (issues: LiveIssue[]) => void;
/** connecting: opening (or re-opening) the stream; live: connected; offline: waiting to retry */
export type LiveState = "connecting" | "live" | "offline";

export interface LiveConnection {
  state: LiveState;
  /** Calls `listener` with the changed issues of each update; returns the unsubscribe function */
  subscribe: (listener: LiveListener) => () => void;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

/**
 * One live-updates stream for the open project (ProjectLayout): the worker's news about
 * new issues, new events, finished AI analyses and fix steps. Reconnects by itself (2 s,
 * then up to 30 s apart while the API is down; the server also ends each stream after
 * 15 minutes so it reconnects with a fresh access token). Pages subscribe to it.
 */
export function useLiveConnection(projectId: string): LiveConnection {
  const [state, setState] = useState<LiveState>("connecting");
  const listeners = useRef(new Set<LiveListener>());

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    void (async () => {
      let wait = 2000;
      while (!signal.aborted) {
        setState("connecting");
        try {
          const res = await openStream(`/api/dashboard/projects/${projectId}/live`, signal);
          const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += value;
            // Messages end with a blank line: "event: update\ndata: {...}\n\n"
            let end: number;
            while ((end = buffer.indexOf("\n\n")) !== -1) {
              const frame = buffer.slice(0, end);
              buffer = buffer.slice(end + 2);
              const event = /^event: (.*)$/m.exec(frame)?.[1];
              const data = /^data: (.*)$/m.exec(frame)?.[1];
              if (event === "ready") {
                setState("live");
                wait = 2000;
              } else if (event === "update" && data) {
                const issues = (JSON.parse(data) as { issues: LiveIssue[] }).issues;
                for (const listener of listeners.current) listener(issues);
              }
            }
          }
        } catch {
          // the API is down, or the page moved on: retry below unless aborted
        }
        if (signal.aborted) return;
        setState("offline");
        await sleep(wait, signal);
        wait = Math.min(wait * 2, 30_000);
      }
    })();

    return () => controller.abort();
  }, [projectId]);

  const subscribe = useCallback((listener: LiveListener) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  return { state, subscribe };
}

/**
 * Runs `onUpdate` for each live update (the newest callback, without re-subscribing).
 * `live` comes from useProject().
 */
export function useLiveUpdates(live: LiveConnection, onUpdate: LiveListener) {
  const latest = useRef(onUpdate);
  useEffect(() => {
    latest.current = onUpdate;
  });
  const { subscribe } = live;
  useEffect(() => subscribe((issues) => latest.current(issues)), [subscribe]);
}
