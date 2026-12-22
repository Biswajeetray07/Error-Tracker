import { ArrowLeft, Check, ChevronRight, Copy, Search, X } from "lucide-react";
import { useState, type ButtonHTMLAttributes, type ComponentType, type ReactNode } from "react";
import { Link } from "react-router";
import type { ApiError } from "../lib/api";
import { inputClass } from "../lib/styles";
import type { IssueStatus } from "../lib/types";
import { cn } from "../lib/utils";

// The shared building blocks. Colours are design tokens (src/index.css), so all of this
// works in light and dark mode.

type Variant = "primary" | "secondary" | "danger" | "ghost";
type Icon = ComponentType<{ className?: string }>;

const VARIANTS: Record<Variant, string> = {
  primary: "bg-primary text-primary-foreground shadow-xs hover:bg-primary/85",
  secondary: "bg-card text-foreground shadow-xs ring-1 ring-inset ring-border hover:bg-muted",
  danger: "bg-card text-danger shadow-xs ring-1 ring-inset ring-danger/30 hover:bg-danger/10",
  ghost: "text-muted-foreground hover:bg-muted hover:text-foreground",
};

export function Button({
  variant = "secondary",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium whitespace-nowrap transition-[background-color,color,box-shadow,transform] duration-150 active:translate-y-px disabled:pointer-events-none disabled:opacity-50",
        VARIANTS[variant],
        className,
      )}
      {...props}
    />
  );
}

/** A link that looks like a Button (landing page, docs). size "lg" for hero calls to action. */
export function ButtonLink({
  to,
  variant = "secondary",
  size = "md",
  className,
  children,
}: {
  to: string;
  variant?: Variant;
  size?: "md" | "lg";
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      to={to}
      className={cn(
        "inline-flex items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-[background-color,color,box-shadow,transform] duration-150 active:translate-y-px",
        size === "lg" ? "h-10 px-4 text-sm" : "h-8 px-3 text-sm",
        VARIANTS[variant],
        className,
      )}
    >
      {children}
    </Link>
  );
}

/**
 * The one card style. Header: title + optional one-line description, actions on the right.
 * Footer (optional): a hint on the left, buttons on the right. `flush` = content goes to the
 * edges (lists, tables).
 */
export function Card({
  title,
  description,
  actions,
  footer,
  children,
  className = "",
  flush = false,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  footer?: { hint?: ReactNode; actions?: ReactNode };
  /** Optional: a card can be just a header (a title with a control on the right) */
  children?: ReactNode;
  className?: string;
  flush?: boolean;
}) {
  const header = title || actions;
  return (
    <section className={cn("overflow-hidden rounded-2xl border border-border bg-card shadow-[0_1px_2px_rgb(0_0_0/0.04)]", className)}>
      {header && (
        <header className={cn("flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-6 pt-5", children != null ? "pb-4" : "pb-5")}>
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-tight text-foreground">{title}</h2>
            {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      {children != null && <div className={flush ? cn(header && "border-t border-border/60") : header ? "px-6 pb-6" : "p-6"}>{children}</div>}
      {footer && (
        <footer className="flex flex-col gap-3 border-t border-border/60 bg-muted/30 px-6 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-xs text-muted-foreground">{footer.hint}</div>
          {footer.actions && <div className="flex flex-wrap items-center gap-2 sm:justify-end">{footer.actions}</div>}
        </footer>
      )}
    </section>
  );
}

/**
 * The top of every page, in the landing page's style: a small teal label (the project, "Admin"),
 * a big title, at most one short line, actions on the right.
 */
export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  back,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  back?: { to: string; label: string };
}) {
  return (
    <div className="mb-10">
      {back && (
        <Link to={back.to} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
          {back.label}
        </Link>
      )}
      <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          {eyebrow && <p className="mb-2 truncate text-xs font-medium tracking-wider text-brand uppercase">{eyebrow}</p>}
          <h1 className="text-3xl font-semibold tracking-tight break-words text-foreground">{title}</h1>
          {description && <div className="mt-2 text-[15px] text-muted-foreground">{description}</div>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

const TONE_TILE: Record<Tone, string> = {
  neutral: "bg-muted text-foreground ring-border",
  info: "bg-info/10 text-info ring-info/20",
  success: "bg-success/10 text-success ring-success/20",
  warning: "bg-warning/10 text-warning ring-warning/20",
  danger: "bg-danger/10 text-danger ring-danger/20",
  brand: "bg-brand/10 text-brand ring-brand/20",
};

/** An icon in a tinted rounded tile (page headers, settings sections, stats) */
export function IconTile({ icon: Icon, tone = "brand", size = "md" }: { icon: Icon; tone?: Tone; size?: "sm" | "md" | "lg" }) {
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center ring-1 ring-inset",
        TONE_TILE[tone],
        size === "lg" ? "h-11 w-11 rounded-xl" : size === "md" ? "h-9 w-9 rounded-lg" : "h-7 w-7 rounded-md",
      )}
      aria-hidden
    >
      <Icon className={size === "lg" ? "h-5 w-5" : size === "md" ? "h-4 w-4" : "h-3.5 w-3.5"} />
    </span>
  );
}

/** Settings layout: the section's name and explanation on the left, its card(s) on the right */
export function SettingsSection({
  title,
  description,
  icon,
  tone = "brand",
  children,
}: {
  title: string;
  description?: ReactNode;
  icon?: Icon;
  tone?: Tone;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-4 border-t border-border py-8 first:border-t-0 first:pt-0 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-10">
      <div className="flex gap-3 lg:block">
        {icon && (
          <div className="lg:mb-3">
            <IconTile icon={icon} tone={tone} size="md" />
          </div>
        )}
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-foreground">{title}</h2>
          {description && <div className="mt-1 text-sm leading-relaxed text-muted-foreground">{description}</div>}
        </div>
      </div>
      <div className="min-w-0 space-y-4">{children}</div>
    </section>
  );
}

/** One form field: label (+ something on its right, like "Forgot password?"), the input, a hint */
export function Field({
  label,
  htmlFor,
  hint,
  aside,
  children,
}: {
  label: ReactNode;
  htmlFor: string;
  hint?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={htmlFor} className="text-sm font-medium text-foreground">
          {label}
        </label>
        {aside}
      </div>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "brand";

const TONE_BOX: Record<Tone, string> = {
  neutral: "border-border bg-muted/50",
  info: "border-info/25 bg-info/10",
  success: "border-success/25 bg-success/10",
  warning: "border-warning/25 bg-warning/10",
  danger: "border-danger/25 bg-danger/10",
  brand: "border-brand/25 bg-brand/10",
};

const TONE_TITLE: Record<Tone, string> = {
  neutral: "text-foreground",
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  brand: "text-brand",
};

/** Every info / success / warning box looks the same: an optional coloured title, readable text below */
export function Notice({ tone = "neutral", title, children, className }: { tone?: Tone; title?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div role={tone === "danger" ? "alert" : undefined} className={cn("rounded-lg border px-3.5 py-3 text-sm", TONE_BOX[tone], className)}>
      {title && <p className={cn("font-medium", TONE_TITLE[tone])}>{title}</p>}
      {children && <div className={cn("text-foreground/80", title && "mt-1")}>{children}</div>}
    </div>
  );
}

/** Label: value rows (issue details, event facts) */
export function DetailList({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="flex min-w-0 flex-wrap gap-1 break-all text-foreground">
            {value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0) ? <span className="text-faint">-</span> : value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A small segmented control (Node.js | Browser, status tabs) */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div className="inline-flex w-fit rounded-lg bg-muted p-0.5" role="tablist" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded-md px-3 py-1 text-sm font-medium transition-colors",
            value === o.value ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Underlined tabs with optional counts; scrolls sideways on phones */
export function TabBar<T extends string>({
  value,
  tabs,
  onChange,
  label,
}: {
  value: T;
  tabs: { value: T; label: string; count?: number }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <div className="flex min-w-max gap-6 border-b border-border" role="tablist" aria-label={label}>
        {tabs.map((t) => {
          const active = t.value === value;
          return (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onChange(t.value)}
              className={cn(
                "-mb-px flex items-center gap-1.5 border-b-2 pb-2.5 text-sm font-medium transition-colors",
                active ? "border-brand text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {t.label}
              {t.count !== undefined && (
                <span className={cn("rounded-full px-1.5 py-px text-[11px] tabular-nums", active ? "bg-brand/10 text-brand" : "bg-muted text-muted-foreground")}>
                  {t.count.toLocaleString()}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** A row of label / value cells with thin dividers (issue summary, ...) */
export function StatStrip({ items }: { items: { label: string; value: ReactNode; icon?: Icon; tone?: Tone }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-border sm:grid-cols-3 lg:grid-cols-6">
      {items.map((item) => (
        <div key={item.label} className="min-w-0 bg-card px-5 py-4">
          <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {item.icon && <item.icon className={cn("h-3.5 w-3.5", item.tone ? TONE_TITLE[item.tone] : "text-faint")} />}
            {item.label}
          </dt>
          <dd className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1 text-lg font-semibold tracking-tight text-foreground">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The bordered frame around a table that stands on its own (inside a flush Card, leave it out) */
export function TableFrame({ children }: { children: ReactNode }) {
  return <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-[0_1px_2px_rgb(0_0_0/0.04)]">{children}</div>;
}

/** Search field with an icon; Enter searches, the × (shown while a search is active) clears it */
export function SearchBox({
  value,
  onChange,
  onSubmit,
  onClear,
  placeholder,
  label,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** Pass only while a search is active */
  onClear?: () => void;
  placeholder: string;
  label: string;
  className?: string;
}) {
  return (
    <form
      role="search"
      className={cn("relative w-full sm:w-72", className)}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
      <input className={cn(inputClass, "h-9 py-0 pr-8 pl-8")} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} />
      {onClear && (
        <button
          type="button"
          onClick={onClear}
          className="absolute top-1/2 right-2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded text-faint hover:bg-muted hover:text-foreground"
          aria-label="Clear search"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
    </form>
  );
}

/** The AI at work: a small teal orb with a turning ring (CSS only) */
export function ThinkingOrb({ className }: { className?: string }) {
  return (
    <span className={cn("relative inline-block h-7 w-7 shrink-0", className)} aria-hidden>
      <span className="absolute inset-0 animate-spin rounded-full bg-[conic-gradient(from_0deg,var(--brand),transparent_55%,var(--brand))] opacity-80 [animation-duration:1.8s]" />
      <span className="absolute inset-[2.5px] rounded-full bg-card" />
      <span className="absolute inset-[7px] animate-pulse rounded-full bg-brand/70 blur-[1px]" />
    </span>
  );
}

/** "The agent is working on it": orb, what it's doing now, a hint below */
export function Working({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-3.5 rounded-lg border border-brand/20 bg-brand/5 px-4 py-3" role="status">
      <ThinkingOrb />
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">{title}</p>
        {children && <div className="mt-0.5 text-xs text-muted-foreground">{children}</div>}
      </div>
    </div>
  );
}

/** A titled part inside a card (Likely cause, Evidence, Code changes, ...) */
export function Subsection({ title, aside, children, className }: { title: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={className}>
      <div className="mb-2 flex items-center justify-between gap-3">
        <h3 className="text-[11px] font-medium tracking-wider text-faint uppercase">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** A fold-out part (earlier attempts, test output, ...): closed until clicked */
export function Disclosure({ title, children, className }: { title: ReactNode; children: ReactNode; className?: string }) {
  return (
    <details className={cn("group rounded-lg border border-border bg-card", className)}>
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3.5 py-2.5 text-sm font-medium text-foreground/80 select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-4 w-4 shrink-0 text-faint transition-transform duration-200 group-open:rotate-90" aria-hidden />
        {title}
      </summary>
      <div className="border-t border-border/60 px-3.5 py-3 text-sm">{children}</div>
    </details>
  );
}

export type StepState = "done" | "active" | "todo" | "failed";

/** Steps with ticks joined by a line (the fix agent's progress), like the landing page's agent picture */
export function Checklist({ steps }: { steps: { label: ReactNode; state: StepState; detail?: ReactNode }[] }) {
  return (
    <ol>
      {steps.map((step, i) => {
        const last = i === steps.length - 1;
        return (
          <li key={i} className="relative grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3">
            {!last && (
              <span
                className={cn("absolute top-7 bottom-1 left-3 w-px -translate-x-1/2", step.state === "done" ? "bg-success/40" : "bg-border")}
                aria-hidden
              />
            )}
            <span
              className={cn(
                "relative mt-0.5 grid h-6 w-6 place-items-center rounded-full text-[11px] font-semibold",
                step.state === "done" && "bg-success text-white",
                step.state === "failed" && "bg-danger text-white",
                step.state === "active" && "bg-brand/10 text-brand ring-1 ring-brand/40",
                step.state === "todo" && "bg-card text-faint ring-1 ring-border",
              )}
            >
              {step.state === "done" ? (
                <Check className="h-3.5 w-3.5" aria-label="done" />
              ) : step.state === "failed" ? (
                <X className="h-3.5 w-3.5" aria-label="failed" />
              ) : step.state === "active" ? (
                <span className="h-2 w-2 animate-pulse rounded-full bg-brand" aria-label="in progress" />
              ) : (
                i + 1
              )}
            </span>
            <div className={cn("min-w-0", last ? "pb-0" : "pb-5")}>
              <p
                className={cn(
                  "text-sm leading-7",
                  step.state === "todo" ? "text-muted-foreground" : "font-medium text-foreground",
                  step.state === "failed" && "text-danger",
                )}
              >
                {step.label}
              </p>
              {step.detail && <div className="text-xs leading-relaxed text-muted-foreground">{step.detail}</div>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** "Learn more →" into a /docs section (long explanations live there, not on the page) */
export function LearnMore({ section, children = "Learn more" }: { section: string; children?: ReactNode }) {
  return (
    <a href={`/docs#${section}`} target="_blank" rel="noreferrer" className="font-medium whitespace-nowrap text-brand hover:underline">
      {children} →
    </a>
  );
}

/** "Live" while the dashboard gets live updates; "Reconnecting…" otherwise (pages still work, just without auto-refresh) */
export function LiveBadge({ state }: { state: "connecting" | "live" | "offline" }) {
  const live = state === "live";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset",
        live ? "bg-success/10 text-success ring-success/25" : "bg-muted text-muted-foreground ring-border",
      )}
      title={live ? "New errors appear here by themselves" : "Live updates are reconnecting; refresh to see the latest"}
    >
      <span className="relative flex h-1.5 w-1.5">
        {live && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success/70" />}
        <span className={cn("relative inline-flex h-1.5 w-1.5 rounded-full", live ? "bg-success" : "bg-faint")} />
      </span>
      {live ? "Live" : state === "connecting" ? "Connecting…" : "Reconnecting…"}
    </span>
  );
}

export function Badge({ children, className = "bg-muted text-foreground/80 ring-border", title }: { children: ReactNode; className?: string; title?: string }) {
  return (
    <span title={title} className={cn("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset", className)}>
      {children}
    </span>
  );
}

const STATUS_STYLE: Record<IssueStatus, string> = {
  unresolved: "bg-danger/10 text-danger ring-danger/30",
  resolved: "bg-success/10 text-success ring-success/30",
  ignored: "bg-muted text-muted-foreground ring-border",
};

const STATUS_DOT: Record<IssueStatus, string> = {
  unresolved: "bg-danger",
  resolved: "bg-success",
  ignored: "bg-faint",
};

export function StatusBadge({ status }: { status: IssueStatus }) {
  return (
    <Badge className={STATUS_STYLE[status]}>
      <span className={cn("h-1.5 w-1.5 rounded-full", STATUS_DOT[status])} aria-hidden />
      {status}
    </Badge>
  );
}

export function ErrorBox({ error }: { error: ApiError | string | undefined | null }) {
  if (!error) return null;
  const message = typeof error === "string" ? error : error.message;
  const issues = typeof error === "string" ? [] : error.issues;
  return (
    <div role="alert" className="rounded-lg border border-danger/25 bg-danger/10 px-3.5 py-3 text-sm text-danger">
      <p>{message}</p>
      {issues.length > 0 && (
        <ul className="mt-1 list-disc pl-5">
          {issues.map((i) => (
            <li key={`${i.path}:${i.message}`}>
              {i.path ? <strong>{i.path}: </strong> : null}
              {i.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground" role="status">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-border border-t-foreground" aria-hidden />
      {label}
    </div>
  );
}

/** A grey placeholder shaped like the content that is loading */
export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-md bg-muted", className)} aria-hidden />;
}

export function EmptyState({ title, children, icon, tone = "brand" }: { title: string; children?: ReactNode; icon?: Icon; tone?: Tone }) {
  return (
    <div className="rounded-2xl border border-dashed border-border bg-card/60 px-6 py-16 text-center">
      {icon && (
        <div className="mb-4 flex justify-center">
          <IconTile icon={icon} tone={tone} size="lg" />
        </div>
      )}
      <p className="font-medium text-foreground">{title}</p>
      {children && <div className="mt-2 text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check className="h-3.5 w-3.5 text-success" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
      {copied ? "Copied" : label}
    </Button>
  );
}

export function CodeBlock({ code }: { code: string }) {
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-lg bg-code p-3 pr-24 font-mono text-xs leading-relaxed text-code-foreground ring-1 ring-inset ring-white/10">{code}</pre>
      <div className="absolute top-2 right-2">
        <CopyButton text={code} />
      </div>
    </div>
  );
}

/** Previous / next page buttons for lists */
export function Pagination({ page, limit, total, onPage }: { page: number; limit: number; total: number; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / limit));
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-between pt-3 text-sm text-muted-foreground">
      <span>
        Page {page} of {pages}
      </span>
      <div className="flex gap-2">
        <Button disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Previous
        </Button>
        <Button disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Next
        </Button>
      </div>
    </div>
  );
}
