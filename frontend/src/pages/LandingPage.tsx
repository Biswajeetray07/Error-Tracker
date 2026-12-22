import {
  ArrowRight,
  Check,
  GitPullRequest,
  Layers,
  MousePointerClick,
  ShieldCheck,
  Sparkles,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import { useEffect } from "react";
import { Navigate, useLocation } from "react-router";
import { useAuth } from "../auth/context";
import { SiteFooter, SiteHeader } from "../components/SiteChrome";
import { ButtonLink, CodeBlock, IconTile } from "../components/ui";
import { cn } from "../lib/utils";

/**
 * The public home page. Signed-in visitors go straight to their projects.
 * Every number here was measured (docs/ROADMAP.md, Rule 2); the product picture is sample data.
 */
export function LandingPage() {
  const { user, checking } = useAuth();
  const { hash } = useLocation();

  // Links like /#features from the docs page: scroll there once the page is drawn
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash]);

  if (!checking && user) return <Navigate to="/projects" replace />;

  return (
    <div className="min-h-screen overflow-x-clip">
      <SiteHeader />
      <main>
        <Hero />
        <Numbers />
        <Features />
        <HowItWorks />
        <CodeSection />
        <FinalCta />
      </main>
      <SiteFooter />
    </div>
  );
}

/* ---------------------------------------------------------------- Hero */

function Hero() {
  return (
    <section className="relative">
      {/* Teal glow and a fading dot grid behind the headline */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[38rem] bg-[radial-gradient(50%_60%_at_50%_0%,color-mix(in_oklab,var(--brand)_16%,transparent),transparent)]"
        aria-hidden
      />
      <div className="bg-dots pointer-events-none absolute inset-x-0 top-0 -z-10 h-[34rem] [mask-image:radial-gradient(ellipse_at_top,black_20%,transparent_70%)]" aria-hidden />

      <div className="mx-auto max-w-6xl px-4 pt-20 pb-16 text-center sm:px-6 sm:pt-28 lg:px-8">
        <a
          href="#how"
          className="inline-flex animate-rise items-center gap-2 rounded-full border border-border bg-card/80 py-1 pr-3 pl-1 text-xs text-muted-foreground shadow-xs backdrop-blur transition-colors hover:text-foreground"
        >
          <span className="rounded-full bg-brand/10 px-2 py-0.5 font-medium text-brand">New</span>
          An AI agent that opens the fix as a pull request
          <ArrowRight className="h-3 w-3" aria-hidden />
        </a>

        <h1
          className="mx-auto mt-6 max-w-4xl animate-rise text-4xl font-semibold tracking-tight text-balance text-foreground sm:text-5xl lg:text-6xl"
          style={{ animationDelay: "80ms", animationFillMode: "backwards" }}
        >
          Every crash, the logs that led to it, <span className="bg-gradient-to-r from-brand to-info bg-clip-text text-transparent">and the fix.</span>
        </h1>
        <p
          className="mx-auto mt-6 max-w-2xl animate-rise text-base leading-7 text-pretty text-muted-foreground sm:text-lg sm:leading-8"
          style={{ animationDelay: "160ms", animationFillMode: "backwards" }}
        >
          Tracewise groups duplicate errors into one issue, follows each request across your services and alerts you once. Its AI explains the likely
          cause, citing the code and logs it read, and can open a pull request with the fix.
        </p>
        <div className="mt-9 flex animate-rise flex-wrap items-center justify-center gap-3" style={{ animationDelay: "240ms", animationFillMode: "backwards" }}>
          <ButtonLink to="/signup" variant="primary" size="lg">
            Get started
            <ArrowRight className="h-4 w-4" aria-hidden />
          </ButtonLink>
          <ButtonLink to="/docs" size="lg">
            Read the docs
          </ButtonLink>
        </div>
        <p className="mt-5 animate-rise text-xs text-faint" style={{ animationDelay: "300ms", animationFillMode: "backwards" }}>
          Node.js and browser SDK · Slack and Discord alerts · The agent never merges: you do
        </p>

        <div className="mt-16 animate-rise sm:mt-20" style={{ animationDelay: "360ms", animationFillMode: "backwards" }}>
          <ProductShot />
        </div>
      </div>
    </section>
  );
}

const SAMPLE_LOGS = [
  { t: "14:02:11.204", service: "web", text: "click  button#place-order", level: "info" },
  { t: "14:02:11.318", service: "api", text: "POST /orders  req=7f3a…", level: "info" },
  { t: "14:02:11.326", service: "payments", text: "charge started  req=7f3a…", level: "info" },
  { t: "14:02:11.701", service: "payments", text: "provider timeout, no charge created", level: "warn" },
  { t: "14:02:11.709", service: "api", text: "TypeError: Cannot read properties of undefined (reading 'id')", level: "error" },
] as const;

const SERVICE_TEXT: Record<string, string> = { web: "text-warning", api: "text-info", payments: "text-brand" };

const AGENT_STEPS = ["Plan checked against a map of the code", "Tests green in GitHub Actions", "Pull request #42 opened, you merged it", "Fix confirmed in production"];

/** A picture of the product (sample data): the issue, its logs across services, the AI and the fix agent */
function ProductShot() {
  return (
    <div className="border-beam mx-auto max-w-5xl rounded-2xl bg-card text-left shadow-2xl ring-1 shadow-black/10 ring-border dark:shadow-black/50">
      {/* Window bar */}
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <span className="h-2.5 w-2.5 rounded-full bg-danger/70" />
        <span className="h-2.5 w-2.5 rounded-full bg-warning/70" />
        <span className="h-2.5 w-2.5 rounded-full bg-success/70" />
        <span className="ml-3 truncate font-mono text-[11px] text-faint">tracewise / shop / issues / TypeError in createOrder</span>
        <span className="ml-auto hidden rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground sm:inline">sample data</span>
      </div>

      <div className="grid lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        {/* Issue + logs */}
        <div className="min-w-0 border-b border-border p-5 lg:border-r lg:border-b-0">
          <div className="flex items-start gap-3">
            <span className="relative mt-1.5 flex h-2 w-2 shrink-0">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-danger/60" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-danger" />
            </span>
            <div className="min-w-0">
              <p className="font-mono text-[13px] break-words">
                <span className="font-semibold text-danger">TypeError</span>
                <span className="text-foreground/80">: Cannot read properties of undefined (reading 'id')</span>
              </p>
              <p className="mt-1 font-mono text-[11px] text-muted-foreground">routes/orders.ts in createOrder</p>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap gap-1.5 text-[11px]">
            {["api", "payments", "web"].map((s) => (
              <span key={s} className={cn("rounded-md bg-muted px-1.5 py-0.5 font-medium ring-1 ring-border ring-inset", SERVICE_TEXT[s])}>
                {s}
              </span>
            ))}
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-muted-foreground ring-1 ring-border ring-inset">release 9c1e2ab</span>
          </div>

          <p className="mt-5 text-[11px] font-medium tracking-wider text-faint uppercase">This request, every service</p>
          <ol className="mt-2 overflow-hidden rounded-lg border border-border font-mono text-[11.5px] leading-relaxed">
            {SAMPLE_LOGS.map((line) => (
              <li
                key={line.t}
                className={cn("flex gap-3 px-3 py-1", line.level === "error" ? "bg-danger/10" : "odd:bg-muted/40")}
              >
                <span className="hidden shrink-0 text-faint sm:inline">{line.t}</span>
                <span className={cn("w-16 shrink-0", SERVICE_TEXT[line.service])}>{line.service}</span>
                <span className={cn("min-w-0 truncate", line.level === "error" ? "font-medium text-danger" : line.level === "warn" ? "text-warning" : "text-foreground/80")}>
                  {line.text}
                </span>
              </li>
            ))}
          </ol>
        </div>

        {/* AI + agent */}
        <div className="min-w-0 space-y-4 p-5">
          <div className="rounded-xl border border-brand/20 bg-brand/5 p-4">
            <p className="flex items-center gap-2 text-[13px] font-medium text-foreground">
              <Sparkles className="h-4 w-4 text-brand" aria-hidden />
              AI root cause
              <span className="ml-auto rounded-md bg-success/10 px-1.5 py-0.5 text-[10px] font-medium text-success ring-1 ring-success/25 ring-inset">high confidence</span>
            </p>
            <p className="mt-2 text-[13px] leading-relaxed text-foreground/85">
              The payment provider timed out <Cite id="L4" />, so no charge was created and <code className="font-mono text-[12px]">createOrder</code> reads{" "}
              <code className="font-mono text-[12px]">charge.id</code> from undefined <Cite id="F1" />.
            </p>
          </div>

          <div className="rounded-xl border border-border p-4">
            <p className="flex items-center gap-2 text-[13px] font-medium text-foreground">
              <GitPullRequest className="h-4 w-4 text-brand" aria-hidden />
              AI fix agent
            </p>
            <ol className="mt-3 space-y-2.5">
              {AGENT_STEPS.map((step, i) => (
                <li key={step} className="flex animate-rise items-center gap-2.5 text-[13px]" style={{ animationDelay: `${700 + i * 220}ms`, animationFillMode: "backwards" }}>
                  <span
                    className={cn(
                      "grid h-5 w-5 shrink-0 place-items-center rounded-full",
                      i === AGENT_STEPS.length - 1 ? "bg-success text-white" : "bg-success/15 text-success",
                    )}
                  >
                    <Check className="h-3 w-3" aria-hidden />
                  </span>
                  <span className={i === AGENT_STEPS.length - 1 ? "font-medium text-success" : "text-foreground/80"}>{step}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}

function Cite({ id }: { id: string }) {
  return (
    <span className="mx-0.5 rounded bg-brand/10 px-1 py-px align-baseline font-mono text-[10.5px] font-semibold text-brand ring-1 ring-brand/25 ring-inset">{id}</span>
  );
}

/* ---------------------------------------------------------------- Numbers (measured) */

const NUMBERS = [
  { value: "820/s", label: "events accepted during a 10,000-event burst" },
  { value: "102 ms", label: "p95 API response during that burst" },
  { value: "1 issue", label: "and 1 alert from the whole burst" },
  { value: "0", label: "duplicates after 1,000 retried events" },
  { value: "4 of 5", label: "planted bugs fixed by the agent, hidden tests included" },
];

function Numbers() {
  return (
    <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:px-8">
      <p className="text-center text-sm font-medium text-muted-foreground">Measured, not promised</p>
      <dl className="mt-6 grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-border sm:grid-cols-3 lg:grid-cols-5">
        {NUMBERS.map((n, i) => (
          <div key={n.label} className={cn("bg-card px-5 py-6", i === NUMBERS.length - 1 && "col-span-2 sm:col-span-1")}>
            <dt className="sr-only">{n.label}</dt>
            <dd className="text-3xl font-semibold tracking-tight text-foreground tabular-nums">{n.value}</dd>
            <dd className="mt-1.5 text-sm leading-snug text-muted-foreground">{n.label}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-center text-xs text-faint">
        Measured with the project's own test scripts in December 2026: burst test in Docker on one laptop, with the rate limit raised for the run; the agent on 5 bugs planted in a demo shop.
      </p>
    </section>
  );
}

/* ---------------------------------------------------------------- Features */

const FEATURES: { icon: LucideIcon; tone: "brand" | "info" | "warning" | "success" | "danger" | "neutral"; title: string; text: string }[] = [
  {
    icon: Layers,
    tone: "brand",
    title: "One issue per bug",
    text: "Errors are grouped by their stack trace, so a thousand identical crashes are one issue and one alert, not a flood.",
  },
  {
    icon: Waypoints,
    tone: "info",
    title: "Logs across services",
    text: "A request ID follows each request through every service. Open a crash and read every service's log lines around it, in order.",
  },
  {
    icon: MousePointerClick,
    tone: "warning",
    title: "What the user did",
    text: "In the browser: the clicks, page changes, network calls and console output that came before the error.",
  },
  {
    icon: Sparkles,
    tone: "brand",
    title: "AI root cause, with sources",
    text: "Likely cause, evidence and a suggested fix. Each statement cites the stack frame, log line or similar past issue it is based on.",
  },
  {
    icon: GitPullRequest,
    tone: "success",
    title: "A fix as a pull request",
    text: "The agent plans the change, passes safety checks and gets your tests green in GitHub Actions. You review and merge.",
  },
  {
    icon: ShieldCheck,
    tone: "danger",
    title: "Personal data removed",
    text: "Emails, phone numbers, card numbers, tokens and passwords are scrubbed in the SDK, again on the server, and before any model sees them.",
  },
];

function Features() {
  return (
    <section id="features" className="scroll-mt-20 border-t border-border/60 bg-muted/30">
      <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:px-8">
        <SectionHeading eyebrow="Features" title="From the crash to the fix, on one page" text="Everything you need to understand an error, without digging through log files." />
        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <div
              key={f.title}
              className="group rounded-xl border border-border bg-card p-6 shadow-xs transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-input hover:shadow-md"
            >
              <IconTile icon={f.icon} tone={f.tone} />
              <h3 className="mt-5 font-semibold text-foreground">{f.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{f.text}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function SectionHeading({ eyebrow, title, text }: { eyebrow: string; title: string; text: string }) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <p className="text-sm font-medium text-brand">{eyebrow}</p>
      <h2 className="mt-2 text-3xl font-semibold tracking-tight text-balance text-foreground sm:text-4xl">{title}</h2>
      <p className="mt-4 text-base leading-7 text-muted-foreground">{text}</p>
    </div>
  );
}

/* ---------------------------------------------------------------- How it works */

const STEPS = [
  { title: "Add the SDK", text: "A few lines in your Node.js app or web page, with your project's key." },
  { title: "Crashes become issues", text: "Grouped, with the stack trace, the request's logs and what the user did. You get one alert." },
  { title: "AI explains", text: "A root cause that cites its sources, and similar issues you fixed before." },
  { title: "The agent fixes", text: "A pull request with a test. After you merge and deploy, Tracewise confirms the fix in production." },
];

function HowItWorks() {
  return (
    <section id="how" className="scroll-mt-20 border-t border-border/60">
      <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:px-8">
        <SectionHeading eyebrow="How it works" title="From your first crash to a confirmed fix" text="Start with error tracking; turn on the AI and the fix agent when you want them." />
        <ol className="relative mt-14 grid gap-10 md:grid-cols-4 md:gap-6">
          {/* The line that joins the steps (wide screens) */}
          <span className="absolute top-5 right-[12.5%] left-[12.5%] hidden h-px bg-gradient-to-r from-brand/10 via-brand/40 to-brand/10 md:block" aria-hidden />
          {STEPS.map((step, i) => (
            <li key={step.title} className="relative text-center">
              <span className="relative mx-auto grid h-10 w-10 place-items-center rounded-full border border-brand/30 bg-card text-sm font-semibold text-brand shadow-xs">
                {i + 1}
              </span>
              <h3 className="mt-5 font-semibold text-foreground">{step.title}</h3>
              <p className="mx-auto mt-2 max-w-xs text-sm leading-relaxed text-muted-foreground">{step.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- Code */

const SNIPPET = `import Tracewise from "tracewise-sdk";

Tracewise.init({
  apiKey: process.env.TRACEWISE_KEY,
  service: "api",
  release: process.env.GIT_COMMIT_SHA,
});

app.use(Tracewise.requestHandler()); // request IDs across services
// ... your routes ...
app.use(Tracewise.errorHandler());   // report route errors`;

function CodeSection() {
  return (
    <section className="border-t border-border/60 bg-muted/30">
      <div className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-20 sm:px-6 lg:grid-cols-2 lg:gap-16 lg:px-8">
        <div>
          <p className="text-sm font-medium text-brand">Set up</p>
          <h2 className="mt-2 text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">A few lines, and crashes come with context</h2>
          <p className="mt-4 text-base leading-7 text-muted-foreground">
            After <code className="font-mono text-sm text-foreground">init()</code>, uncaught exceptions and unhandled rejections are reported, console output is sent as
            logs, and calls to your other services carry the request ID.
          </p>
          <ul className="mt-6 space-y-2.5 text-sm text-foreground/85">
            {["Express middleware for request IDs and route errors", "Browser SDK with breadcrumbs", "Release = your git commit, so fixes can be confirmed"].map((t) => (
              <li key={t} className="flex items-center gap-2.5">
                <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-brand/10 text-brand">
                  <Check className="h-3 w-3" aria-hidden />
                </span>
                {t}
              </li>
            ))}
          </ul>
          <ButtonLink to="/docs" className="mt-8">
            Read the quick start
            <ArrowRight className="h-4 w-4" aria-hidden />
          </ButtonLink>
        </div>
        <div className="min-w-0 rounded-2xl border border-border bg-card p-2 shadow-lg">
          <CodeBlock code={SNIPPET} />
        </div>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- Final call to action */

function FinalCta() {
  return (
    <section className="mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:px-8">
      <div className="relative overflow-hidden rounded-3xl border border-border bg-card px-6 py-16 text-center shadow-sm">
        <div className="bg-dots pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_at_center,black,transparent_70%)]" aria-hidden />
        <div
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_80%_at_50%_100%,color-mix(in_oklab,var(--brand)_14%,transparent),transparent)]"
          aria-hidden
        />
        <div className="relative">
          <h2 className="mx-auto max-w-2xl text-3xl font-semibold tracking-tight text-balance text-foreground sm:text-4xl">Catch your next crash with the logs that led to it</h2>
          <p className="mx-auto mt-4 max-w-xl text-base leading-7 text-muted-foreground">Create a project, add the SDK, and the guided setup waits for your first error.</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <ButtonLink to="/signup" variant="primary" size="lg">
              Get started
              <ArrowRight className="h-4 w-4" aria-hidden />
            </ButtonLink>
            <ButtonLink to="/docs" size="lg">
              Read the docs
            </ButtonLink>
          </div>
        </div>
      </div>
    </section>
  );
}
