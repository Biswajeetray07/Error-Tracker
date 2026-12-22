import type { LucideIcon } from "lucide-react";
import { Suspense, useState, type ReactNode } from "react";
import { NavLink, Outlet } from "react-router";
import { useAuth } from "../auth/context";
import { inputClass } from "../lib/styles";
import { NotFoundPage } from "../pages/NotFoundPage";
import { cn } from "../lib/utils";
import { Button, Loading, PageHeader } from "./ui";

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
    <div className="animate-rise space-y-8">
      <PageHeader eyebrow="Tracewise server" title="Admin" description="Accounts, usage and health." />
      {/* On big screens these are in the sidebar */}
      <nav className="-mx-4 flex gap-6 overflow-x-auto border-b border-border px-4 sm:mx-0 sm:px-0 lg:hidden">
        {TABS.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            end={tab.end}
            className={({ isActive }) =>
              cn(
                "-mb-px border-b-2 pb-2.5 text-sm font-medium whitespace-nowrap transition-colors",
                isActive ? "border-brand text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
      <Suspense fallback={<Loading />}>
        <Outlet />
      </Suspense>
    </div>
  );
}

/** A big number with a label, for the overview. Put them in a StatGrid (cells share thin lines). */
export function Stat({
  label,
  value,
  hint,
  tone = "default",
  icon: Icon,
}: {
  label: string;
  value: number | string;
  hint?: string;
  tone?: "default" | "good" | "bad";
  icon?: LucideIcon;
}) {
  const color = tone === "bad" ? "text-danger" : tone === "good" ? "text-success" : "text-foreground";
  return (
    <div className="min-w-0 bg-card px-6 py-5">
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {Icon && <Icon className="h-3.5 w-3.5 text-faint" aria-hidden />}
        {label}
      </p>
      <p className={cn("mt-2 text-3xl font-semibold tracking-tight tabular-nums", color)}>{typeof value === "number" ? value.toLocaleString() : value}</p>
      {hint && <p className="mt-1.5 truncate text-xs text-faint" title={hint}>{hint}</p>}
    </div>
  );
}

/** The grid around Stats: one bordered block, cells divided by 1 px lines (like the issue page's summary) */
export function StatGrid({ children }: { children: ReactNode }) {
  return (
    <div className="grid gap-px overflow-hidden rounded-2xl border border-border bg-border shadow-[0_1px_2px_rgb(0_0_0/0.04)] sm:grid-cols-2 lg:grid-cols-4">{children}</div>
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
