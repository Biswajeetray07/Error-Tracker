// The Tracewise GitHub App: GitHub sign-in, the user's repos, 1-hour installation tokens.
// Set up once by whoever runs Tracewise (GITHUB_APP_* in .env); website owners then only
// click "Connect with GitHub" and pick a repo. Pure parts and the flow: app-auth.ts.
import type { KeyObject } from "node:crypto";
import { PermanentAiError } from "../ai/errors.js";
import { config } from "../config.js";
import { appJwt, readPrivateKey, type RepoChoice } from "./app-auth.js";
import { github, githubMessage } from "./client.js";

export const githubAppEnabled = Boolean(
  config.GITHUB_APP_SLUG && config.GITHUB_APP_CLIENT_ID && config.GITHUB_APP_CLIENT_SECRET && config.GITHUB_APP_PRIVATE_KEY,
);

let privateKey: KeyObject | null = null;
function appKey(): KeyObject {
  if (!config.GITHUB_APP_PRIVATE_KEY) throw new PermanentAiError("GITHUB_APP_PRIVATE_KEY is not set in backend/.env");
  if (!privateKey) {
    try {
      privateKey = readPrivateKey(config.GITHUB_APP_PRIVATE_KEY);
    } catch {
      throw new PermanentAiError("GITHUB_APP_PRIVATE_KEY in backend/.env is not a valid private key (see .env.example)");
    }
  }
  return privateKey;
}

/** GitHub sign-in page; GitHub comes back to /api/github/callback with ?code=&state= */
export function authorizeUrl(state: string): string {
  return `https://github.com/login/oauth/authorize?${new URLSearchParams({ client_id: config.GITHUB_APP_CLIENT_ID!, state })}`;
}

/** Where the user installs the app on their account and picks repositories */
export function installUrl(): string {
  return `https://github.com/apps/${encodeURIComponent(config.GITHUB_APP_SLUG!)}/installations/new`;
}

/** Exchange the one-time sign-in code for the user's token (8 hours; used once, never stored) */
export async function userTokenFromCode(code: string): Promise<string> {
  const res = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", "user-agent": "tracewise" },
    body: JSON.stringify({ client_id: config.GITHUB_APP_CLIENT_ID, client_secret: config.GITHUB_APP_CLIENT_SECRET, code }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string; error_description?: string };
  if (!data.access_token) throw new Error(`GitHub sign-in failed: ${data.error_description ?? data.error ?? `status ${res.status}`}. Try again.`);
  return data.access_token;
}

export interface UserRepo extends RepoChoice {
  account: string;
  defaultBranch: string;
  private: boolean;
}

const MAX_INSTALLATIONS = 20;
const MAX_REPOS = 100;

/** Repos the user can reach through installations of our app (GitHub decides, not the browser) */
export async function userRepos(userToken: string): Promise<UserRepo[]> {
  const res = await github(userToken, "GET", "/user/installations?per_page=100");
  if (res.status !== 200) throw new Error(`GitHub: could not list your installations (${githubMessage(res.data)})`);
  const installations = ((res.data as { installations?: { id: number; account?: { login?: string } }[] }).installations ?? []).slice(0, MAX_INSTALLATIONS);

  const repos: UserRepo[] = [];
  for (const inst of installations) {
    const list = await github(userToken, "GET", `/user/installations/${inst.id}/repositories?per_page=100`);
    if (list.status !== 200) continue;
    for (const r of (list.data as { repositories?: { full_name: string; default_branch?: string; private?: boolean }[] }).repositories ?? []) {
      repos.push({ installationId: inst.id, repo: r.full_name, account: inst.account?.login ?? "", defaultBranch: r.default_branch ?? "main", private: Boolean(r.private) });
    }
  }
  return repos.sort((a, b) => a.repo.localeCompare(b.repo)).slice(0, MAX_REPOS);
}

/** Installation tokens last 1 hour: reuse one until 5 minutes before it expires */
const tokens = new Map<number, { token: string; expiresAt: number }>();

export async function installationToken(installationId: number): Promise<string> {
  const cached = tokens.get(installationId);
  if (cached && cached.expiresAt - Date.now() > 5 * 60_000) return cached.token;

  const res = await github(await appJwt(appKey(), config.GITHUB_APP_CLIENT_ID!), "POST", `/app/installations/${installationId}/access_tokens`);
  if (res.status === 404) throw new PermanentAiError("The Tracewise GitHub App is no longer installed on this repository: connect it again in Settings");
  if (res.status === 403) throw new PermanentAiError(`GitHub refused a token for this installation (suspended?): ${githubMessage(res.data)}`);
  if (res.status === 401) throw new PermanentAiError("GitHub rejected the app's credentials: check GITHUB_APP_CLIENT_ID and GITHUB_APP_PRIVATE_KEY in backend/.env");
  if (res.status !== 201) throw new Error(`GitHub: could not get an installation token (${res.status} ${githubMessage(res.data)})`);

  const data = res.data as { token: string; expires_at: string };
  tokens.set(installationId, { token: data.token, expiresAt: new Date(data.expires_at).getTime() });
  return data.token;
}
