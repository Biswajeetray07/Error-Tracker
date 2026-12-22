import { useOutletContext } from "react-router";
import type { LiveConnection } from "./live";
import type { Project } from "./types";

/** What ProjectLayout hands to the pages inside it */
export interface ProjectOutlet {
  project: Project;
  reloadProject: () => void;
  /** Live updates for this project (new issues, events, AI, fix steps) */
  live: LiveConnection;
}

export function useProject(): ProjectOutlet {
  return useOutletContext<ProjectOutlet>();
}
