import { useState } from "react";
import { api, toApiError, type ApiError, type ApiOptions } from "./api";

/**
 * Runs one admin action at a time (POST/DELETE to /api/admin/...): which one is busy,
 * its error, and a short "done" message. `after` runs on success (e.g. reload the page's data).
 */
export function useAdminAction(after?: () => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(key: string, path: string, options: ApiOptions, doneMessage: string): Promise<boolean> {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const res = await api<{ message?: string }>(path, { method: "POST", ...options });
      setNotice(res?.message ?? doneMessage);
      after?.();
      return true;
    } catch (err) {
      setError(toApiError(err));
      return false;
    } finally {
      setBusy(null);
    }
  }

  return { busy, error, notice, run };
}
