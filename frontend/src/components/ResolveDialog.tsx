import { CircleCheck } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Button, ErrorBox, Field, IconTile } from "./ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { inputClass } from "../lib/styles";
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

  // Esc closes the dialog
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex animate-fade-in overflow-y-auto bg-black/50 p-4 backdrop-blur-[2px]" onClick={onClose}>
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="m-auto w-full max-w-lg animate-pop-in overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="resolve-title"
      >
        <div className="flex items-start gap-4 border-b border-border/60 px-5 py-4">
          <IconTile icon={CircleCheck} tone="success" />
          <div className="min-w-0">
            <h2 id="resolve-title" className="text-base font-semibold text-foreground">
              Resolve issue
            </h2>
            <p className="mt-0.5 truncate text-sm text-muted-foreground">{issue.title}</p>
          </div>
        </div>

        <div className="space-y-4 px-5 py-5">
          <Field
            label={
              <>
                How was it fixed? <span className="text-danger">*</span>
              </>
            }
            htmlFor="note"
            hint="Shown if this error comes back, and used to explain similar errors later."
          >
            <textarea
              id="note"
              className={`${inputClass} min-h-24`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              required
              minLength={3}
              maxLength={2000}
              placeholder="e.g. the handler now checks the record exists before reading it"
              autoFocus
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Commit or PR link" htmlFor="link">
              <input id="link" type="url" className={inputClass} value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" />
            </Field>
            <Field label="Fixed in release" htmlFor="release">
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
            </Field>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            With a release set, events from older releases still arriving later will not reopen the issue; the same error in a newer release reopens it as a regression.
          </p>
          <ErrorBox error={error} />
        </div>

        <div className="flex justify-end gap-2 border-t border-border/60 bg-muted/40 px-5 py-3">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy || note.trim().length < 3}>
            Resolve
          </Button>
        </div>
      </form>
    </div>
  );
}
