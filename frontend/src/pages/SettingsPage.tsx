import { useEffect, useState, type FormEvent } from "react";
import { Badge, Button, Card, CodeBlock, CopyButton, ErrorBox } from "../components/ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { dateTime, plural } from "../lib/format";
import { useProject } from "../lib/project-outlet";
import { inputClass, labelClass } from "../lib/styles";
import type { CodeIndex, GitHubConnection, KnowledgeFile, KnowledgeUse } from "../lib/types";
import { useApi } from "../lib/useApi";
import { GITHUB_PROJECT_KEY } from "./GitHubCallbackPage";

/** Where apps send their errors (shown in the setup snippets) */
const INGEST_URL: string = import.meta.env.VITE_TRACEWISE_ENDPOINT ?? "http://localhost:4000";

export function SettingsPage() {
  const { project, reloadProject } = useProject();
  const base = `/api/dashboard/projects/${project.id}`;

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="space-y-5">
        <ApiKeyCard apiKey={project.apiKey} base={base} onRotated={reloadProject} />
        <AlertsCard webhook={project.alertWebhookUrl} base={base} onSaved={reloadProject} />
        <RenameCard name={project.name} base={base} onSaved={reloadProject} />
      </div>
      <div className="space-y-5">
        <SetupCard apiKey={project.apiKey} />
        <GitHubCard projectId={project.id} github={project.github} codeIndex={project.codeIndex} base={base} onSaved={reloadProject} />
      </div>
    </div>
  );
}

/** The app's GitHub repo, for the AI fix agent (not needed for error tracking) */
function GitHubCard({
  projectId,
  github,
  codeIndex,
  base,
  onSaved,
}: {
  projectId: string;
  github: GitHubConnection | null;
  codeIndex: CodeIndex | null;
  base: string;
  onSaved: () => void;
}) {
  /** Is "Connect with GitHub" (the Tracewise GitHub App) set up on this server? null = still asking */
  const app = useApi<{ enabled: boolean }>(`${base}/github/app`);
  const appEnabled = app.data ? app.data.enabled : null;
  const [branch, setBranch] = useState(github?.branch ?? "main");
  const [rootDir, setRootDir] = useState(github ? github.rootDir || "/" : "/");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onSaved();
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  }

  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(() => api(`${base}/github`, { method: "PUT", body: { branch, rootDir } }));
  };

  const disconnect = () => {
    if (!window.confirm("Disconnect this repository? The Tracewise app stays installed on GitHub until you remove it there.")) return;
    void run(() => api(`${base}/github`, { method: "DELETE" }));
  };

  /** Off to GitHub: sign in, pick the repo (GitHubCallbackPage finishes it). A fresh link: it is valid 15 minutes. */
  const connectWithGitHub = () =>
    void run(async () => {
      const fresh = await api<{ enabled: boolean; authorizeUrl?: string }>(`${base}/github/app`);
      if (!fresh.authorizeUrl) throw new Error("Connect with GitHub is not set up on this server");
      sessionStorage.setItem(GITHUB_PROJECT_KEY, projectId);
      window.location.assign(fresh.authorizeUrl);
    });

  const connectedViaApp = github?.viaApp === true;
  return (
    <Card title="GitHub repository (AI fix agent)">
      <div className="space-y-3">
        <p className="text-sm text-slate-600">
          Only needed for <strong>"Fix the error"</strong>: the agent reads your code, makes the fix on a new branch and opens a pull request.
          It never merges and never touches your main branch. Error tracking works without this.
        </p>

        {appEnabled === false && (
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            Connect with GitHub is not set up on this server: add the <code className="font-mono">GITHUB_APP_*</code> values to{" "}
            <code className="font-mono">backend/.env</code> (see docs/github-app.md) and restart the API and the worker.
          </p>
        )}
        <ErrorBox error={app.error} />

        {github && !connectedViaApp && (
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            <strong>{github.repo}</strong> was connected with a token, which Tracewise no longer uses. Click <strong>Connect with GitHub</strong> to
            connect it again.
          </p>
        )}

        {connectedViaApp && (
          <p className="text-sm text-slate-700">
            <strong>{github.repo}</strong>, connected with GitHub (the Tracewise app). No token is stored: GitHub gives the agent a 1-hour key when it
            needs one.
          </p>
        )}
        {!github && appEnabled && (
          <p className="text-sm text-slate-700">Sign in with GitHub, install Tracewise on your repository and pick it. No token to create or copy.</p>
        )}

        {appEnabled && (
          <Button variant={connectedViaApp ? "secondary" : "primary"} disabled={busy} onClick={connectWithGitHub}>
            {connectedViaApp ? "Connect another repository with GitHub" : "Connect with GitHub"}
          </Button>
        )}

        {connectedViaApp && (
          <form onSubmit={save} className="space-y-3 border-t border-slate-100 pt-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={labelClass} htmlFor="gh-branch">
                  Main branch
                </label>
                <input id="gh-branch" className={inputClass} value={branch} onChange={(e) => setBranch(e.target.value)} required />
              </div>
              <div>
                <label className={labelClass} htmlFor="gh-root">
                  Root folder of the app
                </label>
                <input id="gh-root" className={inputClass} value={rootDir} onChange={(e) => setRootDir(e.target.value)} placeholder="/ or e.g. apps/shop" />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary" disabled={busy}>
                {busy ? "Checking…" : "Save and check"}
              </Button>
              <Button disabled={busy} onClick={() => void run(() => api(`${base}/github/check`, { method: "POST" }))}>
                Check again
              </Button>
            </div>
          </form>
        )}

        {github && (
          <div>
            <Button variant="danger" disabled={busy} onClick={disconnect}>
              Disconnect
            </Button>
          </div>
        )}
        <ErrorBox error={error} />

        {connectedViaApp && github.check && (
          <div className={`rounded-md border px-3 py-2 ${github.check.ok ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50"}`}>
            <p className="mb-1 text-sm font-medium text-slate-900">
              {github.check.ok ? "Ready for the fix agent" : "Not ready yet: fix the items marked ✗"}
              {github.check.checkedAt && <span className="font-normal text-slate-500"> · checked {dateTime(github.check.checkedAt)}</span>}
            </p>
            <ul className="space-y-0.5 text-sm">
              {github.check.items.map((item) => (
                <li key={item.name} className="flex gap-2">
                  <span className={item.ok ? "text-emerald-700" : "text-red-700"}>{item.ok ? "✓" : "✗"}</span>
                  <span>
                    <span className="font-medium text-slate-800">{item.name}</span>
                    <span className="text-slate-600">: {item.detail}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {connectedViaApp && <KnowledgeSection index={codeIndex} base={base} onChanged={onSaved} />}
    </Card>
  );
}

/** What the fix agent knows about the repo's code (Phase 12b): built from GitHub, cached by file content */
function KnowledgeSection({ index, base, onChanged }: { index: CodeIndex | null; base: string; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [showFiles, setShowFiles] = useState(false);
  const running = index?.status === "queued" || index?.status === "building";

  // While a build runs, refresh every 3 s to show its progress
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(onChanged, 3000);
    return () => clearInterval(timer);
  }, [running, onChanged]);

  // The file list is loaded when opened, and again after each finished build
  const filesPath = showFiles && index?.builtAt ? `${base}/github/knowledge?built=${encodeURIComponent(index.builtAt)}` : null;
  const { data, error: filesError } = useApi<{ files: KnowledgeFile[] }>(filesPath);

  async function rebuild() {
    setBusy(true);
    setError(null);
    try {
      await api(`${base}/github/knowledge`, { method: "POST" });
      onChanged();
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  }

  const appFiles = index ? index.files - index.testFiles : 0;
  const last = index?.lastBuild;
  return (
    <div className="mt-4 space-y-2 border-t border-slate-100 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">What the agent knows about your code</h3>
        <div className="flex gap-2">
          {index?.builtAt && (
            <Button variant="ghost" onClick={() => setShowFiles((v) => !v)}>
              {showFiles ? "Hide files" : "Show files"}
            </Button>
          )}
          <Button disabled={busy || running} onClick={() => void rebuild()}>
            {running ? "Building…" : index ? "Rebuild" : "Build"}
          </Button>
        </div>
      </div>

      {!index && <p className="text-sm text-slate-600">Not built yet. It is built automatically when the connection check passes, or with Build.</p>}
      {index && running && (
        <p className="text-sm text-indigo-700">
          {index.status === "queued" ? "Queued" : "Building"}: {index.progress ?? "…"}
        </p>
      )}
      {index?.status === "failed" && <p className="text-sm text-red-700">The last build failed: {index.error}</p>}

      {index?.builtAt && (
        <div className="space-y-0.5 text-sm text-slate-700">
          <p>
            From commit <code className="font-mono">{index.commit?.slice(0, 7)}</code> on {index.branch} · {dateTime(index.builtAt)}
          </p>
          <p>
            {plural(appFiles, "app file")} and {plural(index.testFiles, "test file")} · {index.symbols} functions, types and constants mapped ·{" "}
            {index.summaries}/{appFiles} files summarised · {index.chunks} searchable
          </p>
          {last && (
            <p className="text-slate-500">
              Last build:{" "}
              {last.fetched + last.summarised + last.embedded === 0
                ? "nothing had changed, everything was reused"
                : `read ${plural(last.fetched, "changed file")}, wrote ${last.summarised} ${last.summarised === 1 ? "summary" : "summaries"}, indexed ${plural(last.embedded, "function")}`}
            </p>
          )}
          <p className={index.rulesFound ? "text-emerald-700" : "text-slate-500"}>
            {index.rulesFound ? "✓ TRACEWISE.md found: the agent follows your rules" : "No TRACEWISE.md in the root folder (optional: your rules for the agent)"}
          </p>
        </div>
      )}

      {index && index.warnings.length > 0 && (
        <ul className="list-disc space-y-0.5 rounded-md border border-amber-200 bg-amber-50 py-2 pr-3 pl-7 text-sm text-amber-800">
          {index.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <ErrorBox error={error ?? filesError} />
      {showFiles && data && <KnowledgeFiles files={data.files} />}
    </div>
  );
}

/** Callers grouped by the function they are in: "app.post("/checkout") handler (src/server.ts:37)" */
function usedByText(uses: KnowledgeUse[]): string {
  const seen = new Map<string, KnowledgeUse>();
  for (const u of uses) if (!seen.has(`${u.path}|${u.from}`)) seen.set(`${u.path}|${u.from}`, u);
  return [...seen.values()].map((u) => `${u.from} (${u.path}:${u.line})`).join(", ");
}

function KnowledgeFiles({ files }: { files: KnowledgeFile[] }) {
  return (
    <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
      {files.map((f) => (
        <li key={f.path}>
          <details className="px-3 py-2">
            <summary className="flex cursor-pointer items-center gap-2 text-sm">
              <code className="font-mono text-slate-800">{f.path}</code>
              {f.isTest && <Badge>test</Badge>}
              <span className="ml-auto text-xs text-slate-500">{plural(f.lines, "line")}</span>
            </summary>
            <div className="mt-2 space-y-2 text-sm">
              {f.summary ? (
                <p className="text-slate-700">
                  {f.summary}
                  {f.summaryOutdated && <span className="text-amber-700"> (written for an older version of the file)</span>}
                </p>
              ) : (
                !f.isTest && <p className="text-slate-500">No summary yet.</p>
              )}
              {f.parseError && <p className="text-red-700">Could not read the code: {f.parseError}</p>}
              {f.symbols.length > 0 && (
                <ul className="space-y-1">
                  {f.symbols.map((s) => (
                    <li key={`${s.name}:${s.line}`}>
                      <code className="font-mono text-xs text-slate-900">{s.name}</code>{" "}
                      <span className="text-xs text-slate-500">
                        {s.kind}, line {s.line}
                        {s.exported ? ", exported" : ""}
                      </span>
                      {s.usedBy.length > 0 && <div className="ml-4 text-xs text-slate-600">used by {usedByText(s.usedBy)}</div>}
                    </li>
                  ))}
                </ul>
              )}
              {f.testedBy.length > 0 && <p className="text-xs text-slate-600">Tested by {f.testedBy.join(", ")}</p>}
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}

function ApiKeyCard({ apiKey, base, onRotated }: { apiKey: string; base: string; onRotated: () => void }) {
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function rotate() {
    if (!window.confirm("Create a new API key? The current key stops working immediately, so update your apps right after.")) return;
    setError(null);
    try {
      await api(`${base}/rotate-key`, { method: "POST" });
      onRotated();
    } catch (err) {
      setError(toApiError(err));
    }
  }

  return (
    <Card title="API key">
      <p className="mb-3 text-sm text-slate-600">
        Your apps send errors and logs with this key. It is <strong>write-only</strong>: it cannot read anything, so it is safe inside a web page.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md bg-slate-100 px-3 py-2 font-mono text-sm text-slate-800">
          {shown ? apiKey : `${apiKey.slice(0, 6)}${"•".repeat(24)}${apiKey.slice(-4)}`}
        </code>
        <Button onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</Button>
        <CopyButton text={apiKey} />
        <Button variant="danger" onClick={() => void rotate()}>
          Rotate
        </Button>
      </div>
      <div className="mt-3">
        <ErrorBox error={error} />
      </div>
    </Card>
  );
}

function AlertsCard({ webhook, base, onSaved }: { webhook: string | null; base: string; onSaved: () => void }) {
  const [url, setUrl] = useState(webhook ?? "");
  const [error, setError] = useState<ApiError | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await action();
      setMessage(success);
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  }

  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api(base, { method: "PATCH", body: { alertWebhookUrl: url.trim() || null } });
      onSaved();
    }, url.trim() ? "Webhook saved." : "Webhook removed: alerts are off.");
  };

  return (
    <Card title="Alerts">
      <form onSubmit={save} className="space-y-3">
        <p className="text-sm text-slate-600">
          One message when a <strong>new issue</strong> appears, and one when a resolved issue <strong>comes back</strong>. Never one per event.
        </p>
        <div>
          <label className={labelClass} htmlFor="webhook">
            Webhook URL (Discord, Slack or any URL that accepts JSON)
          </label>
          <input
            id="webhook"
            type="url"
            className={inputClass}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://discord.com/api/webhooks/…"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={busy || url.trim() === (webhook ?? "")}>
            Save
          </Button>
          <Button
            disabled={busy || !webhook}
            onClick={() => void run(() => api(`${base}/alerts/test`, { method: "POST" }), "Test alert sent. Check your channel.")}
            title={webhook ? undefined : "Save a webhook first"}
          >
            Send test alert
          </Button>
        </div>
        {message && <p className="text-sm text-emerald-700">{message}</p>}
        <ErrorBox error={error} />
      </form>
    </Card>
  );
}

function RenameCard({ name, base, onSaved }: { name: string; base: string; onSaved: () => void }) {
  const [value, setValue] = useState(name);
  const [error, setError] = useState<ApiError | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api(base, { method: "PATCH", body: { name: value } });
      onSaved();
    } catch (err) {
      setError(toApiError(err));
    }
  }

  return (
    <Card title="Project name">
      <form onSubmit={save} className="flex gap-2">
        <input className={inputClass} value={value} onChange={(e) => setValue(e.target.value)} required maxLength={100} aria-label="Project name" />
        <Button type="submit" disabled={value.trim() === name || !value.trim()}>
          Rename
        </Button>
      </form>
      <div className="mt-3">
        <ErrorBox error={error} />
      </div>
    </Card>
  );
}

function SetupCard({ apiKey }: { apiKey: string }) {
  const [tab, setTab] = useState<"node" | "browser">("node");
  const tabClass = (active: boolean) =>
    `rounded px-2.5 py-1 text-xs font-medium ${active ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"}`;

  const node = `// npm install tracewise-sdk
import express from "express";
import Tracewise from "tracewise-sdk";

Tracewise.init({
  apiKey: "${apiKey}",
  endpoint: "${INGEST_URL}",
  service: "api",            // name of this service
  release: "my-app@1.0.0",   // version of this code
});

const app = express();
app.use(express.json());
app.use(Tracewise.requestHandler()); // request IDs across services
// ... your routes ...
app.use(Tracewise.errorHandler());   // report route errors`;

  const browser = `// npm install tracewise-sdk
import Tracewise from "tracewise-sdk/browser";

Tracewise.init({
  apiKey: "${apiKey}",
  endpoint: "${INGEST_URL}",
  release: "my-web@1.0.0",
  // Calls to these get x-request-id, linking browser errors to backend logs
  propagateTo: [window.location.origin],
});`;

  return (
    <Card
      title="Connect your app"
      actions={
        <div className="inline-flex rounded-md bg-slate-100 p-0.5">
          <button type="button" className={tabClass(tab === "node")} onClick={() => setTab("node")}>
            Node.js
          </button>
          <button type="button" className={tabClass(tab === "browser")} onClick={() => setTab("browser")}>
            Browser
          </button>
        </div>
      }
    >
      <p className="mb-3 text-sm text-slate-600">
        {tab === "node"
          ? "Crashes, unhandled rejections and console logs are sent automatically. Calls to your other services carry the request ID."
          : "Errors and unhandled rejections are sent with the clicks, page changes, network calls and console output that came before them."}
      </p>
      <CodeBlock code={tab === "node" ? node : browser} />
    </Card>
  );
}
