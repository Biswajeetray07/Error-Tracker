import { useState } from "react";
import { inputClass } from "../lib/styles";
import { Button } from "./ui";

/**
 * A destructive action that asks to type a word first (the user's email, the project's name).
 * The first click opens the box; the delete button only works once the text matches.
 */
export function DangerConfirm({
  label,
  confirmText,
  explanation,
  busy,
  onConfirm,
  startOpen = false,
  onCancel,
}: {
  label: string;
  confirmText: string;
  explanation: string;
  busy?: boolean;
  onConfirm: (typed: string) => void;
  /** Open straight away (the caller has its own "Delete…" button) */
  startOpen?: boolean;
  onCancel?: () => void;
}) {
  const [open, setOpen] = useState(startOpen);
  const [typed, setTyped] = useState("");
  if (!open) {
    return (
      <Button variant="danger" onClick={() => setOpen(true)}>
        {label}…
      </Button>
    );
  }
  return (
    <div className="space-y-3 rounded-xl border border-danger/25 bg-danger/5 p-4 text-sm">
      <p className="text-danger">{explanation}</p>
      <p className="text-foreground/80">
        Type <strong className="font-mono">{confirmText}</strong> to confirm:
      </p>
      <input className={inputClass} value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
      <div className="flex gap-2">
        <Button variant="danger" disabled={busy || typed.trim() !== confirmText} onClick={() => onConfirm(typed)}>
          {busy ? "Deleting…" : label}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            setOpen(false);
            setTyped("");
            onCancel?.();
          }}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
