// The token the fix agent uses for a project's repo: a 1-hour installation token of the
// Tracewise GitHub App ("Connect with GitHub"), made on demand. Nothing long-lived is
// stored, and the token never leaves the backend.
import { PermanentAiError } from "../ai/errors.js";
import { githubAppEnabled, installationToken } from "./app.js";

export interface RepoAuth {
  installationId?: number | null;
}

export async function repoToken(gh: RepoAuth): Promise<string> {
  if (!gh.installationId) {
    throw new PermanentAiError("This repository was connected with a token, which Tracewise no longer uses: click Connect with GitHub in Settings");
  }
  if (!githubAppEnabled) throw new PermanentAiError("Connect with GitHub is not set up on this server (GITHUB_APP_* in backend/.env, see docs/github-app.md)");
  return installationToken(gh.installationId);
}
