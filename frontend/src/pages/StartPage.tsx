import { ArrowRight, FolderKanban, Shield } from "lucide-react";
import type { ComponentType } from "react";
import { Link, Navigate } from "react-router";
import { useAuth } from "../auth/context";
import { cn } from "../lib/utils";

/**
 * After an admin logs in: work on your own projects, or run the server (admin dashboard).
 * The header's "My projects | Admin" switch moves between the two later. Not an admin: your projects.
 */
export function StartPage() {
  const { user } = useAuth();
  if (user?.role !== "admin") return <Navigate to="/projects" replace />;

  return (
    <div className="mx-auto max-w-2xl animate-rise py-8">
      <div className="text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">Welcome back{user.name ? `, ${user.name}` : ""}</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">Where do you want to go? You can switch at any time from the top bar.</p>
      </div>
      <div className="mt-8 grid gap-4 sm:grid-cols-2">
        <Choice
          to="/projects"
          icon={FolderKanban}
          title="My projects"
          text="Your own apps: their errors, logs, AI analysis and fixes. The same as every user sees."
        />
        <Choice
          to="/admin"
          icon={Shield}
          title="Admin dashboard"
          text="Every account and project on this server: usage, disable or delete, audit log."
          tone="warning"
        />
      </div>
    </div>
  );
}

function Choice({
  to,
  icon: Icon,
  title,
  text,
  tone,
}: {
  to: string;
  icon: ComponentType<{ className?: string }>;
  title: string;
  text: string;
  tone?: "warning";
}) {
  return (
    <Link
      to={to}
      className="group flex flex-col rounded-xl border border-border bg-card p-5 shadow-xs transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-input hover:shadow-md"
    >
      <span
        className={cn(
          "grid h-9 w-9 place-items-center rounded-lg border",
          tone === "warning" ? "border-warning/25 bg-warning/10 text-warning" : "border-border bg-muted text-foreground",
        )}
      >
        <Icon className="h-4 w-4" />
      </span>
      <span className="mt-4 flex items-center gap-1.5 font-semibold text-foreground">
        {title}
        <ArrowRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
      </span>
      <span className="mt-1 text-sm text-muted-foreground">{text}</span>
    </Link>
  );
}
