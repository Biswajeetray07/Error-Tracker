import { useEffect, useState, type FormEvent } from "react";
import { GitBranch, Globe } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router";
import { SetupSnippet } from "../components/SetupSnippet";
import { DangerConfirm } from "../components/DangerConfirm";
import { KeyRow } from "../components/KeyRow";
import { Badge, Button, Card, ErrorBox, Field, LearnMore, Notice, PageHeader, TabBar } from "../components/ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { dateTime, plural } from "../lib/format";
import { useProject } from "../lib/project-outlet";
import { inputClass } from "../lib/styles";
import type { CodeIndex, GitHubConnection, KnowledgeFile, KnowledgeUse } from "../lib/types";
import { useApi } from "../lib/useApi";
import { GITHUB_PROJECT_KEY } from "./GitHubCallbackPage";

const TABS = [
  { value: "connect", label: "Connect" },
  { value: "alerts", label: "Alerts" },
  { value: "agent", label: "AI agent" },
  { value: "general", label: "General" },
] as const;
type Tab = (typeof TABS)[number]["value"];

/** Project settings in four tabs (?tab=), each a narrow column of cards */
export function SettingsPage() {
  const { project, reloadProject } = useProject();
  const base = `/api/dashboard/projects/${project.id}`;
  const [params, setParams] = useSearchParams();
  const asked = params.get("tab");
  const tab: Tab = TABS.some((t) => t.value === asked) ? (asked as Tab) : "connect";

  const connectedViaApp = project.github?.viaApp === true;
  return (
    <div className="animate-rise">
      <PageHeader eyebrow={project.name} title="Settings" />
      <TabBar label="Settings" value={tab} tabs={[...TABS]} onChange={(t) => setParams(t === "connect" ? {} : { tab: t }, { replace: true })} />

      <div key={tab} className="mt-8 max-w-3xl animate-fade-in space-y-6">
        {tab === "connect" && (
          <>
            <SetupSnippet serverKey={project.apiKey} browserKey={project.browserKey} />
            <KeysCard serverKey={project.apiKey} browserKey={project.browserKey} base={base} onRotated={reloadProject} />
            <OriginsCard origins={project.allowedOrigins} base={base} onSaved={reloadProject} />
          </>
        )}
        {tab === "alerts" && <AlertsCard webhook={project.alertWebhookUrl} base={base} onSaved={reloadProject} />}
        {tab === "agent" && (
          <>
            <GitHubCard projectId={project.id} github={project.github} base={base} onSaved={reloadProject} />
            {connectedViaApp && <KnowledgeCard index={project.codeIndex} base={base} onChanged={reloadProject} />}
          </>
        )}
        {tab === "general" && (
          <>
            <RenameCard name={project.name} base={base} onSaved={reloadProject} />
            <DeleteProjectCard name={project.name} base={base} />
          </>
        )}
      </div>
    </div>
  );
}

/** The app's GitHub repo, for the AI fix agent (not needed for error tracking) */
function GitHubCard({
  projectId,
  github,
  base,
  onSaved,
}: {
  projectId: string;
  github: GitHubConnection | null;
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
    <form onSubmit={save}>
      <Card
        title="GitHub repository"
        description={
          <>
            Where “Fix the error” works. It never merges. <LearnMore section="fix-agent" />
          </>
        }
        actions={
          connectedViaApp && (
            <Badge className="bg-success/10 text-success ring-success/30">
              <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden />
              Connected
            </Badge>
          )
        }
        footer={{
          hint: connectedViaApp ? "No token is stored." : "Error tracking works without this.",
          actions: (
            <>
              {github && (
                <Button variant="danger" disabled={busy} onClick={disconnect}>
                  Disconnect
                </Button>
              )}
              {appEnabled && (
                <Button variant={connectedViaApp ? "secondary" : "primary"} disabled={busy} onClick={connectWithGitHub}>
                  {connectedViaApp ? "Connect another repository" : "Connect with GitHub"}
                </Button>
              )}
              {connectedViaApp && (
                <>
                  <Button disabled={busy} onClick={() => void run(() => api(`${base}/github/check`, { method: "POST" }))}>
                    Check again
                  </Button>
                  <Button type="submit" variant="primary" disabled={busy}>
                    {busy ? "Checking…" : "Save and check"}
                  </Button>
                </>
              )}
            </>
          ),
        }}
      >
        <div className="space-y-4">
          {appEnabled === false && (
            <Notice tone="warning" title="Connect with GitHub is not set up on this server">
              Add the <code className="font-mono">GITHUB_APP_*</code> values to <code className="font-mono">backend/.env</code> (see docs/github-app.md) and
              restart the API and the worker.
            </Notice>
          )}
          <ErrorBox error={app.error} />

          {github && !connectedViaApp && (
            <Notice tone="warning" title={`${github.repo} was connected with a token`}>
              Tracewise no longer uses tokens. Click <strong>Connect with GitHub</strong> to connect it again.
            </Notice>
          )}

          {connectedViaApp && (
            <>
              <div className="flex items-center gap-3 rounded-xl border border-border bg-muted/40 px-4 py-3">
                <GitBranch className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 truncate font-mono text-sm text-foreground">{github.repo}</span>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Main branch" htmlFor="gh-branch">
                  <input id="gh-branch" className={inputClass} value={branch} onChange={(e) => setBranch(e.target.value)} required />
                </Field>
                <Field label="App folder" htmlFor="gh-root">
                  <input id="gh-root" className={inputClass} value={rootDir} onChange={(e) => setRootDir(e.target.value)} placeholder="/ or apps/shop" />
                </Field>
              </div>
            </>
          )}
          {!github && appEnabled === null && <p className="text-sm text-muted-foreground">Checking…</p>}
          {!github && appEnabled && <p className="text-sm text-muted-foreground">No repository yet. You pick one on GitHub; there is no token to copy.</p>}

          <ErrorBox error={error} />

          {connectedViaApp && github.check && (
            <Notice
              tone={github.check.ok ? "success" : "warning"}
              title={
                <>
                  {github.check.ok ? "Ready for the fix agent" : "Not ready yet: fix the items marked ✗"}
                  {github.check.checkedAt && <span className="font-normal text-muted-foreground"> · checked {dateTime(github.check.checkedAt)}</span>}
                </>
              }
            >
              <ul className="space-y-1">
                {github.check.items.map((item) => (
                  <li key={item.name} className="flex gap-2">
                    <span className={item.ok ? "text-success" : "text-danger"}>{item.ok ? "✓" : "✗"}</span>
                    <span>
                      <span className="font-medium text-foreground">{item.name}</span>
                      <span className="text-muted-foreground">: {item.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </Notice>
          )}
        </div>
      </Card>
    </form>
  );
}

/** What the fix agent knows about the repo's code (Phase 12b): built from GitHub, cached by file content */
function KnowledgeCard({ index, base, onChanged }: { index: CodeIndex | null; base: string; onChanged: () => void }) {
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
    <Card
      title="What the agent knows about your code"
      description="Built from your repository. Only changed files are read again."
      footer={{
        hint: index?.builtAt ? `From commit ${index.commit?.slice(0, 7) ?? "?"} on ${index.branch ?? "?"} · ${dateTime(index.builtAt)}` : undefined,
        actions: (
          <>
            {index?.builtAt && (
              <Button variant="ghost" onClick={() => setShowFiles((v) => !v)}>
                {showFiles ? "Hide files" : "Show files"}
              </Button>
            )}
            <Button disabled={busy || running} onClick={() => void rebuild()}>
              {running ? "Building…" : index ? "Rebuild" : "Build"}
            </Button>
          </>
        ),
      }}
    >
      <div className="space-y-4">
        {!index && <p className="text-sm text-muted-foreground">Not built yet. It builds by itself once the check passes.</p>}
        {index && running && (
          <Notice tone="brand" title={index.status === "queued" ? "Queued" : "Building"}>
            {index.progress ?? "…"}
          </Notice>
        )}
        {index?.status === "failed" && <Notice tone="danger" title="The last build failed">{index.error}</Notice>}

        {index?.builtAt && (
          <>
            <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border sm:grid-cols-4">
              {[
                ["App files", appFiles],
                ["Test files", index.testFiles],
                ["Functions & types", index.symbols],
                ["Searchable parts", index.chunks],
              ].map(([label, value]) => (
                <div key={label} className="bg-card px-4 py-3.5">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums text-foreground">{Number(value).toLocaleString()}</dd>
                </div>
              ))}
            </dl>
            <div className="space-y-1 text-sm text-muted-foreground">
              <p>
                {index.summaries}/{appFiles} files summarised.
                {last && (
                  <>
                    {" "}
                    Last build:{" "}
                    {last.fetched + last.summarised + last.embedded === 0
                      ? "nothing had changed, everything was reused."
                      : `read ${plural(last.fetched, "changed file")}, wrote ${last.summarised} ${last.summarised === 1 ? "summary" : "summaries"}, indexed ${plural(last.embedded, "function")}.`}
                  </>
                )}
              </p>
              <p className={index.rulesFound ? "text-success" : ""}>
                {index.rulesFound ? "✓ TRACEWISE.md found: the agent follows your rules" : "No TRACEWISE.md (optional: your rules for the agent)"}
              </p>
            </div>
          </>
        )}

        {index && index.warnings.length > 0 && (
          <Notice tone="warning" title="Warnings">
            <ul className="list-disc space-y-0.5 pl-5">
              {index.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </Notice>
        )}
        <ErrorBox error={error ?? filesError} />
        {showFiles && data && <KnowledgeFiles files={data.files} />}
      </div>
    </Card>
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
    <ul className="divide-y divide-border/60 rounded-lg border border-border">
      {files.map((f) => (
        <li key={f.path}>
          <details className="px-3 py-2">
            <summary className="flex cursor-pointer items-center gap-2 text-sm">
              <code className="font-mono text-foreground">{f.path}</code>
              {f.isTest && <Badge>test</Badge>}
              <span className="ml-auto text-xs text-muted-foreground">{plural(f.lines, "line")}</span>
            </summary>
            <div className="mt-2 space-y-2 text-sm">
              {f.summary ? (
                <p className="text-foreground/80">
                  {f.summary}
                  {f.summaryOutdated && <span className="text-warning"> (written for an older version of the file)</span>}
                </p>
              ) : (
                !f.isTest && <p className="text-muted-foreground">No summary yet.</p>
              )}
              {f.parseError && <p className="text-danger">Could not read the code: {f.parseError}</p>}
              {f.symbols.length > 0 && (
                <ul className="space-y-1">
                  {f.symbols.map((s) => (
                    <li key={`${s.name}:${s.line}`}>
                      <code className="font-mono text-xs text-foreground">{s.name}</code>{" "}
                      <span className="text-xs text-muted-foreground">
                        {s.kind}, line {s.line}
                        {s.exported ? ", exported" : ""}
                      </span>
                      {s.usedBy.length > 0 && <div className="ml-4 text-xs text-muted-foreground">used by {usedByText(s.usedBy)}</div>}
                    </li>
                  ))}
                </ul>
              )}
              {f.testedBy.length > 0 && <p className="text-xs text-muted-foreground">Tested by {f.testedBy.join(", ")}</p>}
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}

/** Both keys: copy, show (the secret one), rotate each on its own */
function KeysCard({ serverKey, browserKey, base, onRotated }: { serverKey: string; browserKey: string; base: string; onRotated: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function rotate(key: "server" | "browser") {
    const where = key === "server" ? "your servers' .env" : "your web pages";
    if (!window.confirm(`Make a new ${key} key? The current one stops working at once: update ${where} right after.`)) return;
    setBusy(true);
    setError(null);
    try {
      await api(`${base}/rotate-key`, { method: "POST", body: { key } });
      onRotated();
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  }

  const rotateButton = (key: "server" | "browser") => (
    <Button variant="ghost" disabled={busy} onClick={() => void rotate(key)} title="The old key stops working at once">
      Rotate
    </Button>
  );

  return (
    <Card title="API keys" description="Both are write-only: they send errors and read nothing.">
      <div className="space-y-6">
        <KeyRow
          label="Server key"
          tag="Secret · Node.js"
          value={serverKey}
          secret
          hint="In your server's .env. Refused when sent from a web page."
          action={rotateButton("server")}
        />
        <div className="border-t border-border/60" />
        <KeyRow
          label="Browser key"
          tag="Public · web pages"
          value={browserKey}
          hint="In your web pages. Works only from the sites below."
          action={rotateButton("browser")}
        />
        <ErrorBox error={error} />
      </div>
    </Card>
  );
}

/** The sites allowed to use the browser key. Every add or remove is saved at once. */
function OriginsCard({ origins, base, onSaved }: { origins: string[]; base: string; onSaved: () => void }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function save(next: string[]) {
    setBusy(true);
    setError(null);
    try {
      await api(base, { method: "PATCH", body: { allowedOrigins: next } });
      setValue("");
      onSaved();
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  }

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim()) void save([...origins, value.trim()]);
  };

  return (
    <Card
      title="Allowed sites"
      description={
        <>
          Where the browser key works. Other sites get refused. <LearnMore section="browser" />
        </>
      }
    >
      <div className="space-y-4">
        {origins.length === 0 ? (
          <Notice tone="warning" title="Any website can use your browser key">
            Add the sites your app runs on, such as https://myshop.com and http://localhost:5173.
          </Notice>
        ) : (
          <ul className="divide-y divide-border/60 rounded-xl border border-border">
            {origins.map((origin) => (
              <li key={origin} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span className="flex min-w-0 items-center gap-2.5">
                  <Globe className="h-4 w-4 shrink-0 text-faint" aria-hidden />
                  <span className="truncate font-mono text-[13px] text-foreground">{origin}</span>
                </span>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void save(origins.filter((o) => o !== origin))}
                  aria-label={`Remove ${origin}`}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={add} className="flex flex-col gap-2 sm:flex-row">
          <input
            className={inputClass}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="https://myshop.com"
            aria-label="Site to allow"
          />
          <Button type="submit" variant="primary" disabled={busy || !value.trim()}>
            Add site
          </Button>
        </form>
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
    <form onSubmit={save}>
      <Card
        title="Alerts"
        description={
          <>
            One message per new issue, and one when a resolved issue comes back. <LearnMore section="alerts" />
          </>
        }
        footer={{
          hint: message ? <span className="text-success">{message}</span> : "Discord, Slack, or any URL that takes JSON.",
          actions: (
            <>
              <Button
                disabled={busy || !webhook}
                onClick={() => void run(() => api(`${base}/alerts/test`, { method: "POST" }), "Test alert sent. Check your channel.")}
                title={webhook ? undefined : "Save a webhook first"}
              >
                Send test alert
              </Button>
              <Button type="submit" variant="primary" disabled={busy || url.trim() === (webhook ?? "")}>
                Save
              </Button>
            </>
          ),
        }}
      >
        <Field label="Webhook URL" htmlFor="webhook">
          <input
            id="webhook"
            type="url"
            className={inputClass}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://discord.com/api/webhooks/…"
          />
        </Field>
        {error && (
          <div className="mt-4">
            <ErrorBox error={error} />
          </div>
        )}
      </Card>
    </form>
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
    <form onSubmit={save}>
      <Card
        title="Project name"
        description="Shown in the dashboard and in alerts."
        footer={{
          actions: (
            <Button type="submit" variant="primary" disabled={value.trim() === name || !value.trim()}>
              Save
            </Button>
          ),
        }}
      >
        <input id="project-name" aria-label="Project name" className={inputClass} value={value} onChange={(e) => setValue(e.target.value)} required maxLength={100} />
        {error && (
          <div className="mt-4">
            <ErrorBox error={error} />
          </div>
        )}
      </Card>
    </form>
  );
}

/** Deletes the project and all its data, after typing its name */
function DeleteProjectCard({ name, base }: { name: string; base: string }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function remove(typed: string) {
    setBusy(true);
    setError(null);
    try {
      await api(base, { method: "DELETE", body: { confirm: typed } });
      navigate("/projects", { replace: true });
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
    }
  }

  return (
    <Card className="border-danger/30" title="Delete project" description="Its keys, issues, events, logs and fixes are deleted at once. This can't be undone.">
      <div className="space-y-4">
        <DangerConfirm
          label="Delete project"
          confirmText={name}
          explanation="Apps still sending with its keys get refused. Pull requests the agent opened stay on GitHub."
          busy={busy}
          onConfirm={(typed) => void remove(typed)}
        />
        <ErrorBox error={error} />
      </div>
    </Card>
  );
}
