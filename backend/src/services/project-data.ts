import type { Types } from "mongoose";
import { forgetProject } from "../middleware/api-key-auth.js";
import {
  AlertModel,
  CodeChunkModel,
  CodeFileModel,
  EventModel,
  FixModel,
  IssueModel,
  LogEntryModel,
  ProjectModel,
  ReleaseModel,
} from "../models/index.js";

/**
 * Deletes a project and everything stored for it: events, issues, logs, alerts, releases,
 * the fix agent's code knowledge and fixes. Its keys stop working at once.
 * (Jobs already queued for it find no project and are skipped by the worker.)
 */
export async function deleteProjectAndData(project: { _id: Types.ObjectId }): Promise<void> {
  const projectId = project._id;
  // The project first: from now on the SDK's key is refused and no new data arrives
  await ProjectModel.deleteOne({ _id: projectId });
  forgetProject(projectId.toString());
  await Promise.all([
    EventModel.deleteMany({ projectId }),
    IssueModel.deleteMany({ projectId }),
    LogEntryModel.deleteMany({ projectId }),
    AlertModel.deleteMany({ projectId }),
    ReleaseModel.deleteMany({ projectId }),
    CodeFileModel.deleteMany({ projectId }),
    CodeChunkModel.deleteMany({ projectId }),
    FixModel.deleteMany({ projectId }),
  ]);
}
