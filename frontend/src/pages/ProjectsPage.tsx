import { ArrowRight, FolderPlus, Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ProjectTile } from "../components/ProjectSwitcher";
import { Button, EmptyState, ErrorBox, Field, PageHeader, Skeleton } from "../components/ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { plural, timeAgo } from "../lib/format";
import { inputClass } from "../lib/styles";
import type { Project, ProjectSummary } from "../lib/types";
import { useApi, useNow } from "../lib/useApi";
import { cn } from "../lib/utils";

/** "New project": a name, then straight to its guided setup (key, SDK code, waits for the first error) */
function NewProjectForm({ onCancel }: { onCancel?: () => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ project: Project }>("/api/dashboard/projects", { body: { name } });
      navigate(`/projects/${res.project.id}/setup`);
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={create} className="animate-rise rounded-2xl border border-border bg-card shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
      <div className="space-y-4 p-6">
        <Field label="Project name" htmlFor="project-name" hint="One per app or website. It gets its own API key.">
          <input
            id="project-name"
            className={inputClass}
            placeholder="My shop"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={100}
            autoFocus
          />
        </Field>
        <ErrorBox error={error} />
      </div>
      <div className="flex justify-end gap-2 border-t border-border/60 bg-muted/30 px-6 py-3.5">
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Creating…" : "Create project"}
        </Button>
      </div>
    </form>
  );
}

function ProjectCard({ project, now }: { project: ProjectSummary; now: number }) {
  const healthy = project.openIssues === 0;
  return (
    <Link
      to={`/projects/${project.id}`}
      className="group flex h-full flex-col rounded-2xl border border-border bg-card p-5 shadow-[0_1px_2px_rgb(0_0_0/0.04)] transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-input hover:shadow-lg"
    >
      <div className="flex items-center gap-3">
        <ProjectTile name={project.name} className="h-8 w-8 rounded-lg text-sm" />
        <p className="min-w-0 flex-1 truncate font-semibold text-foreground">{project.name}</p>
        <ArrowRight className="h-4 w-4 -translate-x-1 text-faint opacity-0 transition-all group-hover:translate-x-0 group-hover:opacity-100" aria-hidden />
      </div>
      <p className={cn("mt-5 text-3xl font-semibold tracking-tight tabular-nums", healthy ? "text-foreground" : "text-danger")}>
        {project.openIssues.toLocaleString()}
      </p>
      <p className="mt-0.5 text-xs text-muted-foreground">{project.openIssues === 1 ? "open issue" : "open issues"}</p>
      <div className="mt-4 flex items-center justify-between border-t border-border/60 pt-3 text-xs">
        <span className={cn("inline-flex items-center gap-1.5 font-medium", healthy ? "text-success" : "text-danger")}>
          <span className={cn("h-1.5 w-1.5 rounded-full", healthy ? "bg-success" : "animate-pulse bg-danger")} aria-hidden />
          {healthy ? "All clear" : "Needs attention"}
        </span>
        <span className="text-faint">Created {timeAgo(project.createdAt, now)}</span>
      </div>
    </Link>
  );
}

/** The last tile of the grid: opens the form */
function NewProjectTile({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex h-full min-h-40 w-full flex-col items-center justify-center rounded-2xl border border-dashed border-border text-sm text-muted-foreground transition-colors hover:border-brand/40 hover:bg-brand/[0.03] hover:text-foreground"
    >
      <span className="grid h-9 w-9 place-items-center rounded-full bg-muted ring-1 ring-border transition-colors group-hover:bg-brand/10 group-hover:text-brand group-hover:ring-brand/25">
        <Plus className="h-4 w-4" aria-hidden />
      </span>
      <span className="mt-3 font-medium">New project</span>
    </button>
  );
}

export function ProjectsPage() {
  const { data, error } = useApi<{ projects: ProjectSummary[] }>("/api/dashboard/projects");
  const now = useNow();
  // "New project" in the sidebar's project switcher opens the form (?new=1)
  const [params, setParams] = useSearchParams();
  const creating = params.get("new") === "1";
  const setCreating = (open: boolean) => setParams(open ? { new: "1" } : {}, { replace: true });

  const projects = data?.projects ?? [];
  const totalOpen = projects.reduce((sum, p) => sum + p.openIssues, 0);

  return (
    <div className="animate-rise space-y-8">
      <PageHeader
        eyebrow="Workspace"
        title="Projects"
        description={
          data && projects.length > 0
            ? `${plural(projects.length, "project")} · ${totalOpen === 0 ? "all clear" : plural(totalOpen, "open issue")}`
            : "One per app or website."
        }
        actions={
          !creating &&
          projects.length > 0 && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" aria-hidden />
              New project
            </Button>
          )
        }
      />

      {creating && (
        <div className="max-w-xl">
          <NewProjectForm onCancel={() => setCreating(false)} />
        </div>
      )}
      <ErrorBox error={error} />

      {!data ? (
        !error && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-40 rounded-2xl" />
            ))}
          </div>
        )
      ) : projects.length === 0 ? (
        !creating && (
          <EmptyState icon={FolderPlus} title="Create your first project">
            <p className="mx-auto max-w-xs">Add the SDK to your app with its key. Errors show up here in seconds.</p>
            <Button variant="primary" className="mt-6" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" aria-hidden />
              New project
            </Button>
          </EmptyState>
        )
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {projects.map((p) => (
            <li key={p.id}>
              <ProjectCard project={p} now={now} />
            </li>
          ))}
          {!creating && (
            <li>
              <NewProjectTile onClick={() => setCreating(true)} />
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
