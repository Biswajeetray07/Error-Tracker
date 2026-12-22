import { ArrowRight, Check } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { Link } from "react-router";
import { SetupSnippet } from "../components/SetupSnippet";
import { KeyRow } from "../components/KeyRow";
import { ButtonLink, Card, CodeBlock, ErrorBox, LearnMore, PageHeader } from "../components/ui";
import { useProject } from "../lib/project-outlet";
import type { IssueListResponse } from "../lib/types";
import { useApi } from "../lib/useApi";
import { cn } from "../lib/utils";

const TEST_ERROR = `// Anywhere after Tracewise.init(...)
Tracewise.captureException(new Error("My first Tracewise error"));

// In a short script (not a server), wait for it to be sent before exiting:
await Tracewise.flush();`;

/**
 * Guided setup, opened right after "Create project": the key, the SDK code, a test error, then
 * this page waits (checking every 3 s) until the first error arrives and links to it.
 */
export function SetupPage() {
  const { project } = useProject();
  // The newest issue, whatever its status: the first one to arrive ends the wait
  const latest = useApi<IssueListResponse>(`/api/dashboard/projects/${project.id}/issues?sort=lastSeen&limit=1`);
  const first = latest.data?.issues[0];
  const reload = latest.reload;

  useEffect(() => {
    if (first) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") reload();
    }, 3000);
    return () => clearInterval(timer);
  }, [first, reload]);

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow={project.name}
        title="Set up"
        description="Keys, SDK, test error. This page notices the first one by itself."
        actions={
          <Link to={`/projects/${project.id}`} className="text-sm text-muted-foreground hover:text-foreground hover:underline">
            Skip for now
          </Link>
        }
      />

      <ol className="space-y-0">
        <Step n={1} title="Your project's keys">
          <Card>
            <div className="space-y-6">
              <KeyRow label="Server key" tag="Secret · Node.js" value={project.apiKey} secret hint="Keep it in your server's .env, never in a web page." />
              <KeyRow label="Browser key" tag="Public · web pages" value={project.browserKey} hint="Safe in a page. Limit it to your sites in Settings." />
            </div>
          </Card>
        </Step>

        <Step n={2} title="Add the SDK to your app" aside={<LearnMore section="install">Install guide</LearnMore>}>
          <SetupSnippet serverKey={project.apiKey} browserKey={project.browserKey} />
        </Step>

        <Step n={3} title="Send a test error">
          <Card>
            <CodeBlock code={TEST_ERROR} />
            <p className="mt-4 text-xs text-muted-foreground">Or let your app crash: real errors arrive the same way.</p>
          </Card>
        </Step>

        <Step n={4} title={first ? "Your first error arrived" : "Waiting for your first error…"} done={!!first} last>
          {latest.error ? (
            <ErrorBox error={latest.error} />
          ) : first ? (
            <Card>
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="truncate font-mono text-[13px] text-foreground">{first.title}</p>
                  <p className="mt-1 text-xs text-muted-foreground">Grouped into an issue, with its stack trace and logs.</p>
                </div>
                <ButtonLink to={`/projects/${project.id}/issues/${first._id}`} variant="primary" className="shrink-0">
                  Open the issue
                  <ArrowRight className="h-4 w-4" aria-hidden />
                </ButtonLink>
              </div>
            </Card>
          ) : (
            <div className="flex items-center gap-3 rounded-2xl border border-dashed border-brand/30 bg-brand/[0.03] px-5 py-4 text-sm text-muted-foreground">
              <span className="relative flex h-2.5 w-2.5 shrink-0">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand/60" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-brand" />
              </span>
              Listening for errors from {project.name}…
            </div>
          )}
        </Step>
      </ol>
    </div>
  );
}

/** One numbered step with a line down to the next one (like "How it works" on the landing page) */
function Step({
  n,
  title,
  aside,
  done = false,
  last = false,
  children,
}: {
  n: number;
  title: string;
  aside?: ReactNode;
  done?: boolean;
  last?: boolean;
  children: ReactNode;
}) {
  return (
    <li className="relative grid grid-cols-[2.25rem_minmax(0,1fr)] gap-x-5">
      {!last && <span className="absolute top-11 bottom-2 left-[1.125rem] w-px -translate-x-1/2 bg-gradient-to-b from-brand/40 to-border" aria-hidden />}
      <span
        className={cn(
          "relative grid h-9 w-9 place-items-center rounded-full text-sm font-semibold tabular-nums ring-1 transition-colors",
          done ? "bg-success text-white ring-success" : "bg-brand/10 text-brand ring-brand/25",
        )}
      >
        {done ? <Check className="h-4 w-4" aria-label="Done" /> : n}
      </span>
      <div className={cn("min-w-0", last ? "pb-2" : "pb-10")}>
        <div className="flex h-9 items-center justify-between gap-3">
          <h2 className="text-base font-semibold tracking-tight text-foreground">{title}</h2>
          {aside && <span className="text-sm">{aside}</span>}
        </div>
        <div className="mt-3">{children}</div>
      </div>
    </li>
  );
}
