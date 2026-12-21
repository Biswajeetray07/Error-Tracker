import { useState } from "react";
import { NavLink, Outlet } from "react-router";
import { useAuth } from "../auth/context";
import { inputClass } from "../lib/styles";
import { NotFoundPage } from "../pages/NotFoundPage";
import { Button } from "./ui";

const TABS = [
  { to: "/admin", label: "Overview", end: true },
  { to: "/admin/users", label: "Users", end: false },
  { to: "/admin/projects", label: "Projects", end: false },
  { to: "/admin/audit", label: "Audit log", end: false },
];

/**
 * The admin area: a tab bar over the admin pages. Non-admins see "Page not found"
 * (the API answers them 404 too: this only decides what to show).
 */
export function AdminLayout() {
  const { user } = useAuth();
  if (user?.role !== "admin") return <NotFoundPage />;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Admin</h1>
        <p className="text-sm text-slate-500">Accounts, usage and health of this Tracewise server. Every action is written to the audit log.</p>
      </div>
      <nav className="flex gap-1 border-b border-slate-200">
        {TABS.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            end={tab.end}
            className={({ isActive }) =>
              `-mb-px border-b-2 px-3 py-2 text-sm font-medium ${
                isActive ? "border-indigo-600 text-indigo-700" : "border-transparent text-slate-500 hover:text-slate-800"
              }`
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </div>
  );
}

/** A big number with a label, for the overview */
export function Stat({ label, value, hint, tone = "default" }: { label: string; value: number | string; hint?: string; tone?: "default" | "good" | "bad" }) {
  const color = tone === "bad" ? "text-red-700" : tone === "good" ? "text-emerald-700" : "text-slate-900";
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`mt-1 text-2xl font-semibold tabular-nums ${color}`}>{typeof value === "number" ? value.toLocaleString() : value}</p>
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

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
    <div className="space-y-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm">
      <p className="text-red-800">{explanation}</p>
      <p className="text-slate-700">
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
