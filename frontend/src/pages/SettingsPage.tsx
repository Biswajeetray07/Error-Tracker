import { useState, type FormEvent } from "react";
import { Button, Card, CodeBlock, CopyButton, ErrorBox } from "../components/ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { dateTime } from "../lib/format";
import { useProject } from "../lib/project-outlet";
import { inputClass, labelClass } from "../lib/styles";
import type { GitHubConnection } from "../lib/types";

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
        <GitHubCard github={project.github} base={base} onSaved={reloadProject} />
      </div>
    </div>
  );
}

/** The app's GitHub repo, for the AI fix agent (not needed for error tracking) */
function GitHubCard({ github, base, onSaved }: { github: GitHubConnection | null; base: string; onSaved: () => void }) {
  const [repo, setRepo] = useState(github?.repo ?? "");
  const [branch, setBranch] = useState(github?.branch ?? "main");
  const [rootDir, setRootDir] = useState(github ? github.rootDir || "/" : "/");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      setToken("");
      onSaved();
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  }

  const save = (e: FormEvent) => {
    e.preventDefault();
    const body = { repo, branch, rootDir, ...(token.trim() ? { token: token.trim() } : {}) };
    void run(() => api(`${base}/github`, { method: "PUT", body }));
  };

  const disconnect = () => {
    if (!window.confirm("Disconnect this repository? The stored token is deleted.")) return;
    void run(() => api(`${base}/github`, { method: "DELETE" }));
  };

  return (
    <Card title="GitHub repository (AI fix agent)">
      <form onSubmit={save} className="space-y-3">
        <p className="text-sm text-slate-600">
          Only needed for <strong>"Fix the error"</strong>: the agent reads your code, makes the fix on a new branch and opens a pull request.
          It never merges and never touches your main branch. Error tracking works without this.
        </p>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className={labelClass} htmlFor="gh-repo">
              Repository
            </label>
            <input id="gh-repo" className={inputClass} value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/name or https://github.com/owner/name" required />
          </div>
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
          <div className="sm:col-span-2">
            <label className={labelClass} htmlFor="gh-token">
              Token {github?.tokenHint && <span className="font-normal text-slate-500">(stored: …{github.tokenHint}; leave empty to keep it)</span>}
            </label>
            <input
              id="gh-token"
              type="password"
              autoComplete="off"
              className={inputClass}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={github ? "Paste a new token to replace the stored one" : "github_pat_…"}
              required={!github}
            />
            <p className="mt-1 text-xs text-slate-500">
              A{" "}
              <a className="text-indigo-700 hover:underline" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer noopener">
                fine-grained token
              </a>{" "}
              for this one repository with <strong>Contents: Read and write</strong>, <strong>Pull requests: Read and write</strong> and{" "}
              <strong>Actions: Read</strong>. Stored encrypted; never shown again.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "Checking…" : github ? "Save and check" : "Connect"}
          </Button>
          {github && (
            <>
              <Button disabled={busy} onClick={() => void run(() => api(`${base}/github/check`, { method: "POST" }))}>
                Check again
              </Button>
              <Button variant="danger" disabled={busy} onClick={disconnect}>
                Disconnect
              </Button>
            </>
          )}
        </div>
        <ErrorBox error={error} />

        {github?.check && (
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
      </form>
    </Card>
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
