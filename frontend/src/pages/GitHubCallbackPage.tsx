import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Button, Card, ErrorBox, Field, Loading, PageHeader } from "../components/ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { inputClass } from "../lib/styles";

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
      navigate(`/projects/${projectId}/settings?tab=agent`);
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
    }
  };

  const back = projectId ? `/projects/${projectId}/settings?tab=agent` : "/projects";

  if (!projectId) {
    return (
      <Card title="Connect with GitHub">
        <p className="text-sm text-muted-foreground">
          Start from a project: <Link className="text-brand hover:underline" to="/projects">open it</Link>, then Settings → Connect with GitHub.
        </p>
      </Card>
    );
  }

  return (
    <div className="mx-auto max-w-xl animate-rise">
      <PageHeader eyebrow="AI fix agent" title="Connect with GitHub" description="Pick the repository the agent works in." />
      <Card>
        {githubError ? (
          <div className="space-y-3">
            <ErrorBox error={`GitHub: ${githubError}`} />
            <Link className="text-sm text-brand hover:underline" to={back}>
              Back to Settings
            </Link>
          </div>
        ) : !answer ? (
          <div className="space-y-3">
            {!error && <Loading label={installed ? "Installed. Signing in to GitHub again…" : "Asking GitHub for your repositories…"} />}
            <ErrorBox error={error} />
            {error && (
              <Link className="text-sm text-brand hover:underline" to={back}>
                Back to Settings
              </Link>
            )}
          </div>
        ) : answer.repos.length === 0 ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Signed in. Tracewise isn't installed on any repository you can access yet. Install it and choose the repository of this app: GitHub then brings you back here.
            </p>
            <Button variant="primary" onClick={() => window.location.assign(answer.installUrl)}>
              Install Tracewise on GitHub
            </Button>
          </div>
        ) : (
          <form onSubmit={(e) => void connect(e)} className="space-y-4">
            <Field
              label="Repository"
              htmlFor="app-repo"
              hint={
                <>
                  Not listed?{" "}
                  <a className="text-brand hover:underline" href={answer.installUrl}>
                    Add it to Tracewise on GitHub
                  </a>
                </>
              }
            >
              <select id="app-repo" className={inputClass} value={repo} onChange={(e) => pick(e.target.value)}>
                {answer.repos.map((r) => (
                  <option key={r.repo} value={r.repo}>
                    {r.repo}
                    {r.private ? " (private)" : ""}
                  </option>
                ))}
              </select>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Main branch" htmlFor="app-branch">
                <input id="app-branch" className={inputClass} value={branch} onChange={(e) => setBranch(e.target.value)} required />
              </Field>
              <Field label="Root folder of the app" htmlFor="app-root">
                <input id="app-root" className={inputClass} value={rootDir} onChange={(e) => setRootDir(e.target.value)} placeholder="/ or e.g. apps/shop" />
              </Field>
            </div>
            <div className="flex items-center gap-3 pt-1">
              <Button type="submit" variant="primary" disabled={busy || !repo}>
                {busy ? "Checking…" : "Connect"}
              </Button>
              <Link className="text-sm text-muted-foreground hover:text-foreground hover:underline" to={back}>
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
