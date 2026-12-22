import { Suspense } from "react";
import { Link, Outlet, useParams } from "react-router";
import { useLiveConnection } from "../lib/live";
import type { ProjectOutlet } from "../lib/project-outlet";
import type { Project } from "../lib/types";
import { useApi } from "../lib/useApi";
import { EmptyState, ErrorBox, Loading } from "./ui";

/**
 * Wraps every page of one project: loads the project (the backend answers 404 if it is not
 * yours) and hands it to the page. The project's name is in the top bar (project switcher);
 * each page has its own header.
 */
export function ProjectLayout() {
  const { projectId = "" } = useParams();
  const { data, error, reload } = useApi<{ project: Project }>(`/api/dashboard/projects/${projectId}`);
  const project = data?.project.id === projectId ? data.project : undefined;
  const live = useLiveConnection(projectId);

  if (error?.status === 404) {
    return (
      <EmptyState title="Project not found">
        It does not exist, or it belongs to another account.{" "}
        <Link className="font-medium text-brand hover:underline" to="/projects">
          Back to your projects
        </Link>
      </EmptyState>
    );
  }
  if (error) return <ErrorBox error={error} />;
  if (!project) return <Loading />;

  const outlet: ProjectOutlet = { project, reloadProject: reload, live };
  return (
    <div className="animate-rise">
      <Suspense fallback={<Loading />}>
        <Outlet context={outlet} />
      </Suspense>
    </div>
  );
}
