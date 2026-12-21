import type { ReactNode } from "react";
import { Link, Navigate, Outlet, useLocation } from "react-router";
import { useAuth } from "../auth/context";
import { ErrorBoundary } from "./ErrorBoundary";
import { Button, Loading } from "./ui";

/** Pages behind login: not logged in -> /login, then back here afterwards. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, checking } = useAuth();
  const location = useLocation();
  if (checking) {
    return (
      <div className="mx-auto max-w-6xl px-6">
        <Loading />
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return <>{children}</>;
}

export function Logo() {
  return (
    <span className="flex items-center gap-2 font-semibold text-slate-900">
      <span className="grid h-7 w-7 place-items-center rounded-md bg-indigo-600 text-sm text-white">T</span>
      Tracewise
    </span>
  );
}

/** For admins: switch between their own projects and the admin dashboard */
function AreaSwitch({ inAdmin }: { inAdmin: boolean }) {
  const item = (active: boolean) =>
    `rounded px-2.5 py-1 font-medium ${active ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"}`;
  return (
    <nav className="flex rounded-md bg-slate-100 p-0.5" aria-label="Switch area">
      <Link to="/" className={item(!inAdmin)}>
        My projects
      </Link>
      <Link to="/admin" className={item(inAdmin)}>
        Admin
      </Link>
    </nav>
  );
}

export function Layout() {
  const { user, logout } = useAuth();
  const location = useLocation();
  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-6">
          <Link to="/">
            <Logo />
          </Link>
          <div className="flex items-center gap-3 text-sm">
            {user?.role === "admin" && <AreaSwitch inAdmin={location.pathname.startsWith("/admin")} />}
            <Link to="/account" className="text-slate-600 hover:text-slate-900 hover:underline" title="Account and password">
              {user?.name || user?.email}
            </Link>
            <Button variant="ghost" onClick={() => void logout()}>
              Log out
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-6 py-6">
        <ErrorBoundary key={location.pathname}>
          <Outlet />
        </ErrorBoundary>
      </main>
    </div>
  );
}
