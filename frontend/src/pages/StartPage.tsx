import { Link, Navigate } from "react-router";
import { useAuth } from "../auth/context";

/**
 * After an admin logs in: work on your own projects, or run the server (admin dashboard).
 * The header's "My projects | Admin" switch moves between the two later. Not an admin: your projects.
 */
export function StartPage() {
  const { user } = useAuth();
  if (user?.role !== "admin") return <Navigate to="/" replace />;

  const card = "block rounded-lg border border-slate-200 bg-white p-6 shadow-sm transition hover:border-indigo-300 hover:shadow";
  return (
    <div className="mx-auto max-w-2xl space-y-6 py-6">
      <div className="text-center">
        <h1 className="text-xl font-semibold text-slate-900">Welcome back{user.name ? `, ${user.name}` : ""}</h1>
        <p className="mt-1 text-sm text-slate-500">Where do you want to go? You can switch at any time from the top bar.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Link to="/" className={card}>
          <p className="font-semibold text-slate-900">My projects</p>
          <p className="mt-2 text-sm text-slate-500">Your own apps: their errors, logs, AI analysis and fixes. The same as every user sees.</p>
        </Link>
        <Link to="/admin" className={`${card} ring-1 ring-amber-200`}>
          <p className="font-semibold text-amber-800">Admin dashboard</p>
          <p className="mt-2 text-sm text-slate-500">Every account and project on this server: usage, system health, disable or delete, audit log.</p>
        </Link>
      </div>
    </div>
  );
}
