import { useState, type FormEvent } from "react";
import { Button, Card, CodeBlock, CopyButton, ErrorBox } from "../components/ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { useProject } from "../lib/project-outlet";
import { inputClass, labelClass } from "../lib/styles";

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
      <SetupCard apiKey={project.apiKey} />
    </div>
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
