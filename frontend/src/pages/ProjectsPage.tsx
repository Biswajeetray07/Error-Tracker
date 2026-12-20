import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { Button, EmptyState, ErrorBox, Loading } from "../components/ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { plural, timeAgo } from "../lib/format";
import { inputClass } from "../lib/styles";
import type { Project, ProjectSummary } from "../lib/types";
import { useApi, useNow } from "../lib/useApi";

export function ProjectsPage() {
  const { data, error } = useApi<{ projects: ProjectSummary[] }>("/api/dashboard/projects");
  const navigate = useNavigate();
  const now = useNow();

  const [name, setName] = useState("");
  const [createError, setCreateError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setCreateError(null);
    try {
      const res = await api<{ project: Project }>("/api/dashboard/projects", { body: { name } });
      // Straight to setup: the new key and the SDK snippet
      navigate(`/projects/${res.project.id}/settings`);
    } catch (err) {
      setCreateError(toApiError(err));
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Projects</h1>
          <p className="text-sm text-slate-500">One project per app. Each has its own API key and issues.</p>
        </div>
        <form onSubmit={create} className="flex gap-2">
          <input
            className={`${inputClass} w-56`}
            placeholder="New project name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={100}
          />
          <Button type="submit" variant="primary" disabled={busy}>
            Create
          </Button>
        </form>
      </div>
      <ErrorBox error={createError} />
      <ErrorBox error={error} />

      {!data ? (
        !error && <Loading />
      ) : data.projects.length === 0 ? (
        <EmptyState title="No projects yet">
          Create one above. To use the demo app's project instead, run this in <code>backend/</code> with your login email:
          <pre className="mt-2 inline-block rounded bg-slate-100 px-2 py-1 font-mono text-xs text-slate-800">npm run claim:demo -- you@example.com</pre>
        </EmptyState>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.projects.map((p) => (
            <li key={p.id}>
              <Link
                to={`/projects/${p.id}`}
                className="block rounded-lg border border-slate-200 bg-white p-4 shadow-sm transition hover:border-indigo-300 hover:shadow"
              >
                <p className="font-medium text-slate-900">{p.name}</p>
                <p className={`mt-2 text-sm ${p.openIssues > 0 ? "text-red-700" : "text-emerald-700"}`}>
                  {p.openIssues > 0 ? plural(p.openIssues, "open issue") : "No open issues"}
                </p>
                <p className="mt-1 text-xs text-slate-400">Created {timeAgo(p.createdAt, now)}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
