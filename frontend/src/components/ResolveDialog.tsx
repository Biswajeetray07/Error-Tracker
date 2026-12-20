import { useState, type FormEvent } from "react";
import { Button, ErrorBox } from "./ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { inputClass, labelClass } from "../lib/styles";
import type { Issue } from "../lib/types";

/**
 * Resolving needs a fix note: it is shown when the issue comes back
 * (regression alert) and, in Phase 11, quoted by the AI for similar issues.
 */
export function ResolveDialog({
  projectId,
  issue,
  onClose,
  onResolved,
}: {
  projectId: string;
  issue: Issue;
  onClose: () => void;
  onResolved: () => void;
}) {
  const [note, setNote] = useState("");
  const [link, setLink] = useState("");
  const [fixedInRelease, setFixedInRelease] = useState("");
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/dashboard/projects/${projectId}/issues/${issue._id}/resolve`, {
        body: {
          note: note.trim(),
          ...(link.trim() ? { link: link.trim() } : {}),
          ...(fixedInRelease.trim() ? { fixedInRelease: fixedInRelease.trim() } : {}),
        },
      });
      onResolved();
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-10 flex overflow-y-auto bg-slate-900/40 p-4" onClick={onClose}>
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="m-auto w-full max-w-lg space-y-4 rounded-lg bg-white p-5 shadow-xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="resolve-title"
      >
        <div>
          <h2 id="resolve-title" className="text-base font-semibold text-slate-900">
            Resolve issue
          </h2>
          <p className="mt-1 truncate text-sm text-slate-500">{issue.title}</p>
        </div>
        <div>
          <label className={labelClass} htmlFor="note">
            How was it fixed? <span className="text-red-600">*</span>
          </label>
          <textarea
            id="note"
            className={`${inputClass} min-h-24`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            required
            minLength={3}
            maxLength={2000}
            placeholder="e.g. applyCoupon now checks that the coupon exists before reading its discount"
            autoFocus
          />
          <p className="mt-1 text-xs text-slate-500">Shown if this error comes back, and used to explain similar errors later.</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelClass} htmlFor="link">
              Commit or PR link
            </label>
            <input id="link" type="url" className={inputClass} value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" />
          </div>
          <div>
            <label className={labelClass} htmlFor="release">
              Fixed in release
            </label>
            <input
              id="release"
              className={inputClass}
              value={fixedInRelease}
              onChange={(e) => setFixedInRelease(e.target.value)}
              list="known-releases"
              placeholder="e.g. shop@1.0.1"
            />
            <datalist id="known-releases">
              {issue.releases.map((r) => (
                <option key={r} value={r} />
              ))}
            </datalist>
          </div>
        </div>
        <p className="text-xs text-slate-500">
          With a release set, events from older releases still arriving later will not reopen the issue; the same error in a newer release reopens it as a regression.
        </p>
        <ErrorBox error={error} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || note.trim().length < 3}>
            Resolve
          </Button>
        </div>
      </form>
    </div>
  );
}
