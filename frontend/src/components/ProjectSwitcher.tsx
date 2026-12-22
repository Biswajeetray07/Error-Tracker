import { ChevronsUpDown, LayoutGrid, Plus } from "lucide-react";
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import type { ProjectSummary } from "../lib/types";
import { useApi } from "../lib/useApi";
import { cn } from "../lib/utils";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "./Menu";

/** Project colours: same name, same colour, everywhere */
const TILE_COLORS = [
  "from-teal-400 to-teal-600",
  "from-sky-400 to-sky-600",
  "from-emerald-400 to-emerald-600",
  "from-amber-400 to-orange-500",
  "from-rose-400 to-rose-600",
  "from-cyan-400 to-blue-600",
];

function tileColor(name: string): string {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return TILE_COLORS[hash % TILE_COLORS.length]!;
}

/** The first letter of a project, in a small coloured tile */
export function ProjectTile({ name, className }: { name: string; className?: string }) {
  return (
    <span
      className={cn(
        "grid h-6 w-6 shrink-0 place-items-center rounded-md bg-gradient-to-br text-[11px] font-semibold text-white shadow-xs ring-1 ring-black/5 ring-inset",
        tileColor(name),
        className,
      )}
      aria-hidden
    >
      {name.trim()[0]?.toUpperCase() ?? "?"}
    </span>
  );
}

/** Which project is open, and a list to jump to another one or create one */
export function ProjectSwitcher({ projectId }: { projectId: string | undefined }) {
  const navigate = useNavigate();
  const { data, reload } = useApi<{ projects: ProjectSummary[] }>("/api/dashboard/projects");
  const projects = data?.projects ?? [];
  const current = projects.find((p) => p.id === projectId);

  // A project made (or opened) since the list was loaded: load it again
  useEffect(() => {
    if (projectId && data && !current) reload();
  }, [projectId, data, current, reload]);
  // Back from a project to the list (e.g. after deleting it): load the list again
  const lastProjectId = useRef(projectId);
  useEffect(() => {
    if (lastProjectId.current && !projectId) reload();
    lastProjectId.current = projectId;
  }, [projectId, reload]);

  return (
    <Menu
      label="Switch project"
      align="start"
      className="w-64"
      buttonClassName="flex h-8 max-w-[14rem] items-center gap-2 rounded-lg px-2 text-left text-sm transition-colors hover:bg-muted aria-expanded:bg-muted sm:max-w-[18rem]"
      button={
        <>
          {current ? <ProjectTile name={current.name} className="h-5 w-5 rounded text-[10px]" /> : <LayoutGrid className="h-4 w-4 text-faint" aria-hidden />}
          <span className={cn("min-w-0 flex-1 truncate font-medium", !current && "text-muted-foreground")}>{current?.name ?? "Select a project"}</span>
          <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />
        </>
      }
    >
      <MenuLabel>Projects</MenuLabel>
      <div className="max-h-64 overflow-y-auto">
        {projects.map((p) => (
          <MenuItem key={p.id} onSelect={() => navigate(`/projects/${p.id}`)} selected={p.id === projectId}>
            <span className="flex items-center gap-2">
              <ProjectTile name={p.name} className="h-5 w-5 text-[10px]" />
              {p.name}
            </span>
          </MenuItem>
        ))}
        {projects.length === 0 && <p className="px-2 py-1.5 text-sm text-muted-foreground">No projects yet</p>}
      </div>
      <MenuSeparator />
      <MenuItem icon={LayoutGrid} onSelect={() => navigate("/projects")}>
        All projects
      </MenuItem>
      <MenuItem icon={Plus} onSelect={() => navigate("/projects?new=1")}>
        New project
      </MenuItem>
    </Menu>
  );
}
