import { useOutletContext } from "react-router";
import type { Project } from "./types";

/** What ProjectLayout hands to the pages inside it */
export interface ProjectOutlet {
  project: Project;
  reloadProject: () => void;
}

export function useProject(): ProjectOutlet {
  return useOutletContext<ProjectOutlet>();
}
