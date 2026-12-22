import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { SiteFooter, SiteHeader } from "../components/SiteChrome";
import { CodeBlock, Notice } from "../components/ui";
import { cn } from "../lib/utils";

// The public quick start. Only what the SDK and the app really do today.

const SECTIONS = [
  { id: "quick-start", title: "Quick start" },
  { id: "install", title: "Install the SDK" },
  { id: "node", title: "Node.js" },
  { id: "browser", title: "Browser" },
  { id: "releases", title: "Releases" },
  { id: "requests", title: "Logs and request IDs" },
  { id: "context", title: "Users, tags, breadcrumbs" },
  { id: "manual", title: "Reporting errors yourself" },
  { id: "alerts", title: "Alerts" },
  { id: "ai", title: "AI root-cause analysis" },
  { id: "fix-agent", title: "AI fix agent" },
  { id: "privacy", title: "Privacy and your keys" },
] as const;

const INSTALL = `# The SDK is not on npm yet: build it from the Tracewise repository
cd Error-Tracker/sdk
npm install
npm run build

# then, in your app
npm install ../path/to/Error-Tracker/sdk`;

const NODE = `import express from "express";
import Tracewise from "tracewise-sdk";

Tracewise.init({
  apiKey: process.env.TRACEWISE_KEY,      // the server key (secret)
  endpoint: "https://your-tracewise-server", // where Tracewise runs
  service: "api",                         // name of this service
  release: process.env.GIT_COMMIT_SHA,    // version of this code
});

const app = express();
app.use(express.json());
app.use(Tracewise.requestHandler()); // request IDs across services
// ... your routes ...
app.use(Tracewise.errorHandler());   // report route errors`;

const BROWSER = `import Tracewise from "tracewise-sdk/browser";

Tracewise.init({
  apiKey: "tw_pub_…",                     // the browser key (public)
  endpoint: "https://your-tracewise-server",
  release: import.meta.env.VITE_GIT_COMMIT_SHA,
  // Calls to these get x-request-id, linking browser errors to backend logs
  propagateTo: [window.location.origin, "https://api.example.com"],
});`;

const CONTEXT = `Tracewise.setUser({ id: "u_812" });        // only the id is kept
Tracewise.setTag("plan", "pro");
Tracewise.addBreadcrumb({ message: "Coupon applied", data: { code: "SPRING" } });`;

const MANUAL = `try {
  await chargeCard(order);
} catch (err) {
  Tracewise.captureException(err);   // report it and carry on
}

Tracewise.captureMessage("Stock is low", "warn"); // debug | info | warn | error

// Node.js log line with data (console output is sent too)
Tracewise.logger.info("Order paid", { orderId: 991, amount: 100 });

// In a short script, wait for everything to be sent before exiting
await Tracewise.flush();`;

export function DocsPage() {
  const active = useActiveSection();
  const { hash } = useLocation();

  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash]);

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-12 sm:px-6 lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-16 lg:px-8 lg:py-16">
        {/* Contents: a sticky list on wide screens */}
        <aside className="hidden lg:block">
          <nav className="sticky top-24 space-y-0.5 text-sm" aria-label="On this page">
            <p className="mb-3 text-[11px] font-medium tracking-wider text-faint uppercase">On this page</p>
            {SECTIONS.map((s) => (
              <a
                key={s.id}
                href={`#${s.id}`}
                className={cn(
                  "block rounded-md border-l-2 px-3 py-1.5 transition-colors",
                  active === s.id ? "border-brand bg-brand/5 font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {s.title}
              </a>
            ))}
          </nav>
        </aside>

        <article className="min-w-0 max-w-3xl">
          <p className="text-sm font-medium text-brand">Documentation</p>
          <h1 className="mt-2 text-4xl font-semibold tracking-tight text-foreground">Get Tracewise running</h1>
          <p className="mt-4 text-lg leading-8 text-muted-foreground">
            Add the SDK to your app, and crashes arrive with their stack trace, the request's logs from every service and what the user did. Then
            turn on the AI analysis and the fix agent.
          </p>

          <Section id="quick-start" title="Quick start">
            <ol className="space-y-4">
              {[
                <>
                  <Link to="/signup" className="font-medium text-brand hover:underline">
                    Create an account
                  </Link>{" "}
                  and a project. Each app or website is a project with its own two keys.
                </>,
                <>The guided setup opens: copy the keys, add the SDK (below), send a test error.</>,
                <>The setup page notices your first error by itself and links to it.</>,
              ].map((step, i) => (
                <li key={i} className="flex gap-4">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-brand/30 bg-brand/5 text-xs font-semibold text-brand">{i + 1}</span>
                  <P className="mt-0.5">{step}</P>
                </li>
              ))}
            </ol>
          </Section>

          <Section id="install" title="Install the SDK">
            <P>One package for Node.js and the browser. It is not published on npm yet, so you build it once and install it from its folder:</P>
            <CodeBlock code={INSTALL} />
          </Section>

          <Section id="node" title="Node.js">
            <P>
              Call <C>init()</C> as early as possible. From then on, uncaught exceptions and unhandled rejections are reported, console output is sent as
              logs, and outgoing <C>fetch</C>/<C>http</C> calls made during a request carry its request ID. With Express, add the two middlewares:
            </P>
            <CodeBlock code={NODE} />
            <P>
              Use the <strong className="font-medium text-foreground">server key</strong> (<C>tw_srv_…</C>) and keep it in <C>.env</C>, out of git.
              Tracewise refuses it when it is sent from a web page, so a key copied into a page by mistake shows up at once.
            </P>
            <P>
              Other options: <C>environment</C> (default: <C>NODE_ENV</C>), <C>captureConsole</C> (default on), <C>enabled: false</C> to turn it off in
              tests, <C>debug: true</C> to see what it does.
            </P>
          </Section>

          <Section id="browser" title="Browser">
            <P>For web pages built with a bundler (Vite, webpack, …):</P>
            <CodeBlock code={BROWSER} />
            <P>
              Use the <strong className="font-medium text-foreground">browser key</strong> (<C>tw_pub_…</C>): everyone can read a page's code, so this
              key is public by design. In <em>Settings → Connect → Allowed sites</em>, list the sites your app runs on (for example{" "}
              <C>https://myshop.com</C> and <C>http://localhost:5173</C>): the key is then refused from every other website.
            </P>
            <P>
              Errors are sent with breadcrumbs: the clicks, page changes, network calls and console output that came before them. List your own API
              in <C>propagateTo</C> so the browser error and the backend logs of the same request are linked.
            </P>
          </Section>

          <Section id="releases" title="Releases">
            <P>
              Set <C>release</C> to the <strong className="font-medium text-foreground">git commit SHA</strong> of the deployed code. Tracewise uses it to
              notice a fixed error coming back in a newer release (a regression alert), and to confirm a fix in production: it asks GitHub whether a
              release contains the merged fix.
            </P>
            <P>
              Most hosts provide it at build time, for example <C>VERCEL_GIT_COMMIT_SHA</C> (Vercel), <C>RENDER_GIT_COMMIT</C> (Render) or{" "}
              <C>GITHUB_SHA</C> (GitHub Actions). A name like <C>shop@1.4.2</C> also works for regressions, but GitHub can't tell whether it contains a
              fix.
            </P>
          </Section>

          <Section id="requests" title="Logs and request IDs">
            <P>
              <C>requestHandler()</C> gives every incoming request an <C>x-request-id</C> (or keeps the one it came with). Log lines written during the
              request carry it, and so do calls to your other services. On the issue page, the <em>Logs</em> tab then shows every service's lines for
              that request, in time order, with a marker where the crash happened.
            </P>
          </Section>

          <Section id="context" title="Users, tags, breadcrumbs">
            <CodeBlock code={CONTEXT} />
          </Section>

          <Section id="manual" title="Reporting errors yourself">
            <CodeBlock code={MANUAL} />
          </Section>

          <Section id="alerts" title="Alerts">
            <P>
              In <em>Settings → Alerts</em>, paste a Slack or Discord webhook URL (any other URL gets a plain JSON message) and send a test alert. You get
              one message when a new issue appears and one when a resolved issue comes back: never one per event.
            </P>
          </Section>

          <Section id="ai" title="AI root-cause analysis">
            <P>
              When AI is turned on for the server, each new issue gets a likely cause, the evidence and a suggested fix. Every statement cites what it is
              based on: a stack frame <C>[F1]</C>, a log line <C>[L2]</C> or a similar past issue <C>[I1]</C>, found with vector search. Click a citation
              to see it. Citations the model made up are removed and listed. AI can be wrong: check the sources.
            </P>
          </Section>

          <Section id="fix-agent" title="AI fix agent">
            <ol className="list-decimal space-y-2.5 pl-5 text-[15px] leading-7 text-muted-foreground marker:text-faint">
              <li>
                In <em>Settings → AI fix agent</em>, connect with GitHub and pick the app's repository, branch and folder.
              </li>
              <li>
                The repository needs a GitHub Actions workflow that runs your tests <strong className="font-medium text-foreground">on push to any branch</strong>.
              </li>
              <li>
                On an issue, click <em>Fix the error</em>. The agent reads the code, plans the change and writes it with a test that reproduces the crash.
                You see the plan, the diff and the safety checks. Nothing is written to GitHub yet.
              </li>
              <li>
                <em>Apply fix</em> pushes a <C>tracewise/fix-…</C> branch, waits for your tests (up to 3 attempts) and opens a pull request.
              </li>
              <li>You review and merge it. Tracewise never merges.</li>
              <li>
                After you deploy, a release that contains the fix and runs without this error confirms it, and the issue is resolved. If the error comes
                back in such a release, you get an alert.
              </li>
            </ol>
          </Section>

          <Section id="privacy" title="Privacy and your keys">
            <P>
              Emails, phone numbers, card numbers, tokens, passwords and IP addresses are replaced by <C>[REDACTED]</C> in the SDK before anything leaves
              your app, again on the server, and before anything goes to the AI. Of the user, only the id is kept.
            </P>
            <Notice tone="info" title="Both keys are write-only">
              They can send errors and logs to their project but read nothing. If one leaks and you see junk data, rotate it in{" "}
              <em>Settings → Connect</em>: the old key stops working at once and the other key keeps working.
            </Notice>
            <P>
              The limit of allowed sites: the check uses the <C>Origin</C> header, which browsers set and pages can't change. A script outside a browser can
              fake it, so the per-project rate limit, rotating the key and pausing the project stay the protection there. Every error tracker with a
              browser SDK has this limit.
            </P>
          </Section>
        </article>
      </div>
      <SiteFooter />
    </div>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="mt-14 scroll-mt-24 space-y-5 border-t border-border/60 pt-10" data-docs-section>
      <h2 className="text-2xl font-semibold tracking-tight text-foreground">
        <a href={`#${id}`} className="group">
          {title}
          <span className="ml-2 text-faint opacity-0 transition-opacity group-hover:opacity-100" aria-hidden>
            #
          </span>
        </a>
      </h2>
      {children}
    </section>
  );
}

function P({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("text-[15px] leading-7 text-muted-foreground", className)}>{children}</p>;
}

/** Inline code */
function C({ children }: { children: ReactNode }) {
  return <code className="rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[13px] text-foreground">{children}</code>;
}

/** Which section is at the top of the screen (highlights it in the contents list) */
function useActiveSection() {
  const [active, setActive] = useState<string>(SECTIONS[0].id);
  useEffect(() => {
    const sections = [...document.querySelectorAll<HTMLElement>("[data-docs-section]")];
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (visible) setActive(visible.target.id);
      },
      { rootMargin: "-80px 0px -65% 0px" },
    );
    sections.forEach((s) => observer.observe(s));
    return () => observer.disconnect();
  }, []);
  return active;
}
