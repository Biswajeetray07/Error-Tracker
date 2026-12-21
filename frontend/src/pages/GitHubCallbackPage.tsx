import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Button, Card, ErrorBox } from "../components/ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { inputClass, labelClass } from "../lib/styles";

/** Which project started "Connect with GitHub" (set by the Settings page before leaving for GitHub) */
export const GITHUB_PROJECT_KEY = "tw_github_project";

interface AppRepo {
  repo: string;
  account: string;
  defaultBranch: string;
  private: boolean;
}

interface ReposAnswer {
  repos: AppRepo[];
  /** Signed list of the repos above: the server only connects one of them */
  ticket: string;
  installUrl: string;
}

/** A sign-in code works once; React's dev mode runs effects twice */
const usedCodes = new Set<string>();

/**
 * GitHub sends the browser here (through the API's /api/github/callback and /setup):
 * - ?installed=1 after installing the app: sign in again, to list the new repositories
 * - ?code=&state= after sign-in: list the repositories the app is installed on, pick one, connect
 */
export function GitHubCallbackPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const projectId = sessionStorage.getItem(GITHUB_PROJECT_KEY);
  const base = projectId ? `/api/dashboard/projects/${projectId}` : null;

  const code = params.get("code");
  const state = params.get("state");
  const installed = params.get("installed") === "1";
  const githubError = params.get("error_description") ?? params.get("error");

  const [answer, setAnswer] = useState<ReposAnswer | null>(null);
  const [error, setError] = useState<ApiError | string | null>(null);
  const [repo, setRepo] = useState("");
  const [branch, setBranch] = useState("");
  const [rootDir, setRootDir] = useState("/");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!base || githubError) return;
    if (installed) {
      // Back from installing: sign in again (GitHub skips the question this time) to list the repositories
      api<{ enabled: boolean; authorizeUrl?: string }>(`${base}/github/app`).then(
        (r) => (r.authorizeUrl ? window.location.replace(r.authorizeUrl) : setError("Connect with GitHub is not set up on this server")),
        (err: unknown) => setError(toApiError(err)),
      );
      return;
    }
    if (!code || !state || usedCodes.has(code)) return;
    usedCodes.add(code);
    window.history.replaceState(null, "", "/github/callback"); // the code is used up: keep it out of the address bar
    api<ReposAnswer>(`${base}/github/app/repos`, { method: "POST", body: { code, state } }).then(
      (r) => {
        setAnswer(r);
        const first = r.repos[0];
        if (first) {
          setRepo(first.repo);
          setBranch(first.defaultBranch);
        }
      },
      (err: unknown) => setError(toApiError(err)),
    );
  }, [base, code, state, installed, githubError]);

  const pick = (name: string) => {
    setRepo(name);
    setBranch(answer?.repos.find((r) => r.repo === name)?.defaultBranch ?? "main");
  };

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    if (!answer || !base) return;
    setBusy(true);
    setError(null);
    try {
      await api(`${base}/github/app/connect`, { method: "POST", body: { ticket: answer.ticket, repo, branch, rootDir } });
      sessionStorage.removeItem(GITHUB_PROJECT_KEY);
      navigate(`/projects/${projectId}/settings`);
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
    }
  };

  const back = projectId ? `/projects/${projectId}/settings` : "/";

  if (!projectId) {
    return (
      <Card title="Connect with GitHub">
        <p className="text-sm text-slate-600">
          Start from a project: <Link className="text-indigo-700 hover:underline" to="/">open it</Link>, then Settings → Connect with GitHub.
        </p>
      </Card>
    );
  }

  return (
    <div className="mx-auto max-w-xl">
      <Card title="Connect with GitHub">
        {githubError ? (
          <div className="space-y-3">
            <ErrorBox error={`GitHub: ${githubError}`} />
            <Link className="text-sm text-indigo-700 hover:underline" to={back}>
              Back to Settings
            </Link>
          </div>
        ) : !answer ? (
          <div className="space-y-3">
            {!error && <p className="text-sm text-slate-600">{installed ? "Installed. Signing in to GitHub again…" : "Asking GitHub for your repositories…"}</p>}
            <ErrorBox error={error} />
            {error && (
              <Link className="text-sm text-indigo-700 hover:underline" to={back}>
                Back to Settings
              </Link>
            )}
          </div>
        ) : answer.repos.length === 0 ? (
          <div className="space-y-3">
            <p className="text-sm text-slate-600">
              Signed in. Tracewise isn't installed on any repository you can access yet. Install it and choose the repository of this app: GitHub then brings you back here.
            </p>
            <Button variant="primary" onClick={() => window.location.assign(answer.installUrl)}>
              Install Tracewise on GitHub
            </Button>
          </div>
        ) : (
          <form onSubmit={(e) => void connect(e)} className="space-y-3">
            <div>
              <label className={labelClass} htmlFor="app-repo">
                Repository
              </label>
              <select id="app-repo" className={inputClass} value={repo} onChange={(e) => pick(e.target.value)}>
                {answer.repos.map((r) => (
                  <option key={r.repo} value={r.repo}>
                    {r.repo}
                    {r.private ? " (private)" : ""}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-slate-500">
                Not listed?{" "}
                <a className="text-indigo-700 hover:underline" href={answer.installUrl}>
                  Add it to Tracewise on GitHub
                </a>
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={labelClass} htmlFor="app-branch">
                  Main branch
                </label>
                <input id="app-branch" className={inputClass} value={branch} onChange={(e) => setBranch(e.target.value)} required />
              </div>
              <div>
                <label className={labelClass} htmlFor="app-root">
                  Root folder of the app
                </label>
                <input id="app-root" className={inputClass} value={rootDir} onChange={(e) => setRootDir(e.target.value)} placeholder="/ or e.g. apps/shop" />
              </div>
            </div>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={busy || !repo}>
                {busy ? "Checking…" : "Connect"}
              </Button>
              <Link className="self-center text-sm text-slate-600 hover:underline" to={back}>
                Cancel
              </Link>
            </div>
            <ErrorBox error={error} />
          </form>
        )}
      </Card>
    </div>
  );
}
