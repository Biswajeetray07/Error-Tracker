import { useCallback, useEffect, useState } from "react";
import { api, type ApiError, toApiError } from "./api";

interface Result<T> {
  key: string;
  /** The path `data` was loaded from */
  path?: string;
  data?: T;
  error?: ApiError;
}

/**
 * Load JSON from the API and re-load when `path` changes or `reload()` is
 * called. Pass null to load nothing.
 *
 * While a new path loads, `data` still holds the previous result (lists do
 * not flash empty while paging). Detail pages check the id of what they got.
 */
export function useApi<T>(path: string | null) {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<Result<T>>({ key: "" });
  const key = path ? `${version}|${path}` : "";

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const thisKey = `${version}|${path}`;
    api<T>(path, { signal: controller.signal }).then(
      (data) => setResult({ key: thisKey, path, data }),
      (err: unknown) => {
        if (controller.signal.aborted) return; // the page moved on: ignore
        setResult((prev) => ({ key: thisKey, path: prev.path, data: prev.data, error: toApiError(err) }));
      },
    );
    return () => controller.abort();
  }, [path, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);

  return {
    data: result.data,
    error: result.key === key ? result.error : undefined,
    loading: path !== null && result.key !== key,
    /** Loading a different path (another page or filter), not a reload of the same one (e.g. a live update) */
    changing: path !== null && result.key !== key && result.path !== path,
    reload,
  };
}

/** Current time, refreshed every 30 s, for "5 minutes ago" labels. */
export function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
