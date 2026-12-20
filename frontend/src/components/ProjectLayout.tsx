import { Link, NavLink, Outlet, useParams } from "react-router";
import type { ProjectOutlet } from "../lib/project-outlet";
import type { Project } from "../lib/types";
import { useApi } from "../lib/useApi";
import { EmptyState, ErrorBox, Loading } from "./ui";

/**
 * Wraps every page of one project: loads the project (the backend answers 404
 * if it is not yours) and shows the Issues / Settings tabs.
 */
export function ProjectLayout() {
  const { projectId = "" } = useParams();
  const { data, error, reload } = useApi<{ project: Project }>(`/api/dashboard/projects/${projectId}`);
  const project = data?.project.id === projectId ? data.project : undefined;

  if (error?.status === 404) {
    return (
      <EmptyState title="Project not found">
        It does not exist, or it belongs to another account. <Link className="text-indigo-600 hover:underline" to="/">Back to your projects</Link>
      </EmptyState>
    );
  }
  if (error) return <ErrorBox error={error} />;
  if (!project) return <Loading />;

  const tab = ({ isActive }: { isActive: boolean }) =>
    `border-b-2 px-1 pb-2 text-sm font-medium ${isActive ? "border-indigo-600 text-indigo-700" : "border-transparent text-slate-500 hover:text-slate-800"}`;

  const outlet: ProjectOutlet = { project, reloadProject: reload };
  return (
    <div>
      <div className="mb-5">
        <p className="text-sm text-slate-500">
          <Link to="/" className="hover:underline">
            Projects
          </Link>{" "}
          /
        </p>
        <h1 className="text-xl font-semibold text-slate-900">{project.name}</h1>
        <nav className="mt-3 flex gap-5 border-b border-slate-200">
          <NavLink to={`/projects/${projectId}`} end className={tab}>
            Issues
          </NavLink>
          <NavLink to={`/projects/${projectId}/settings`} className={tab}>
            Settings & setup
          </NavLink>
        </nav>
      </div>
      <Outlet context={outlet} />
    </div>
  );
}
