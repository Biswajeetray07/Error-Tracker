import { GitPullRequest, Layers, ScrollText } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { Logo } from "../components/Logo";
import { ThemeToggle } from "../components/ThemeToggle";
import { cn } from "../lib/utils";

/**
 * The sign-in pages' layout: the form on the left, a product preview on the right (wide screens
 * only). The preview is always dark: the `dark` class on it switches the colour tokens inside.
 */
export function AuthShell({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="flex flex-col px-6 py-5 sm:px-10">
        <header className="flex items-center justify-between">
          <Link to="/" aria-label="Tracewise home">
            <Logo />
          </Link>
          <ThemeToggle />
        </header>
        <main className="flex flex-1 items-center justify-center py-12">
          <div className="w-full max-w-sm animate-rise">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">{title}</h1>
            {description && <div className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{description}</div>}
            <div className="mt-8 space-y-5">{children}</div>
            {footer && <p className="mt-8 border-t border-border pt-5 text-sm text-muted-foreground">{footer}</p>}
          </div>
        </main>
      </div>
      <ProductPreview />
    </div>
  );
}

const LOG_LINES = [
  { t: "12:04:31.208", service: "api", text: "POST /orders  user=u_812", level: "info" },
  { t: "12:04:31.214", service: "payments", text: "charge started  amount=49.00", level: "info" },
  { t: "12:04:31.590", service: "payments", text: "provider timeout after 375 ms", level: "warn" },
  { t: "12:04:31.602", service: "api", text: "TypeError: Cannot read properties of undefined (reading 'id')", level: "error" },
] as const;

const FEATURES = [
  { icon: Layers, text: "Every crash grouped into one issue, with its stack trace" },
  { icon: ScrollText, text: "The logs of every service for the request that crashed" },
  { icon: GitPullRequest, text: "An AI root cause, and a fix agent that opens a pull request" },
];

function ProductPreview() {
  return (
    <aside className="dark relative hidden overflow-hidden border-l border-border bg-background text-foreground lg:flex lg:flex-col lg:justify-center lg:px-12 xl:px-16">
      <div className="bg-dots pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_at_center,black_30%,transparent_75%)]" aria-hidden />
      <div className="relative mx-auto w-full max-w-lg">
        <p className="text-sm font-medium text-brand">Error tracking that reads your logs</p>
        <h2 className="mt-2 text-2xl font-semibold tracking-tight text-balance">The error, the request's logs and the fix, on one page.</h2>

        {/* A sample issue (illustration, not real data) */}
        <div className="mt-8 overflow-hidden rounded-xl border border-border bg-card shadow-2xl shadow-black/40">
          <div className="flex items-center gap-2 border-b border-border px-4 py-3">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-danger/60" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-danger" />
            </span>
            <span className="truncate font-mono text-[13px]">
              <span className="font-semibold text-danger">TypeError</span>
              <span className="text-muted-foreground"> in createOrder</span>
            </span>
            <span className="ml-auto shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">api · payments</span>
          </div>
          <ol className="space-y-1 p-4 font-mono text-[12px] leading-relaxed">
            {LOG_LINES.map((line, i) => (
              <li key={line.t} className="flex animate-rise gap-3" style={{ animationDelay: `${200 + i * 140}ms`, animationFillMode: "backwards" }}>
                <span className="shrink-0 text-faint">{line.t}</span>
                <span className={cn("w-16 shrink-0", line.service === "api" ? "text-info" : "text-brand")}>{line.service}</span>
                <span className={cn("min-w-0 truncate", line.level === "error" ? "text-danger" : line.level === "warn" ? "text-warning" : "text-foreground/80")}>
                  {line.text}
                </span>
              </li>
            ))}
          </ol>
          <div className="border-t border-border bg-muted/40 px-4 py-3 text-[13px]">
            <span className="font-medium text-brand">AI root cause · </span>
            <span className="text-muted-foreground">the payment provider timed out, so the order has no charge and `charge.id` is read from undefined.</span>
          </div>
        </div>

        <ul className="mt-8 space-y-3">
          {FEATURES.map(({ icon: Icon, text }) => (
            <li key={text} className="flex items-center gap-3 text-sm text-muted-foreground">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-card">
                <Icon className="h-3.5 w-3.5 text-foreground" aria-hidden />
              </span>
              {text}
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

/** 6-digit code field */
export function CodeInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <input
      id="otp"
      className="block h-12 w-full rounded-md border border-input bg-card px-3 text-center font-mono text-xl tracking-[0.5em] shadow-xs focus:border-ring focus:ring-2 focus:ring-ring/20 focus:outline-none"
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
      inputMode="numeric"
      autoComplete="one-time-code"
      placeholder="000000"
      required
      pattern="\d{6}"
      aria-label="6-digit code"
    />
  );
}
