import { Link } from "react-router";
import { useAuth } from "../auth/context";
import { Logo } from "./Logo";
import { ThemeToggle } from "./ThemeToggle";
import { ButtonLink } from "./ui";

const NAV = [
  { to: "/#features", label: "Features" },
  { to: "/#how", label: "How it works" },
  { to: "/docs", label: "Docs" },
];

/** The public pages' top bar (landing page, docs): logo, links, theme, log in / get started */
export function SiteHeader() {
  const { user } = useAuth();
  return (
    <header className="sticky top-0 z-30 border-b border-border/60 bg-background/75 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-6 lg:px-8">
        <Link to="/" aria-label="Tracewise home">
          <Logo />
        </Link>
        <nav className="hidden items-center gap-1 md:flex" aria-label="Site">
          {NAV.map((item) => (
            <Link key={item.to} to={item.to} className="rounded-md px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground">
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <ThemeToggle />
          {user ? (
            <ButtonLink to="/projects" variant="primary">
              Open dashboard
            </ButtonLink>
          ) : (
            <>
              <ButtonLink to="/login" variant="ghost" className="hidden sm:inline-flex">
                Log in
              </ButtonLink>
              <ButtonLink to="/signup" variant="primary">
                Get started
              </ButtonLink>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

/** The public pages' footer */
export function SiteFooter() {
  return (
    <footer className="border-t border-border/60">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-10 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
        <div>
          <Logo />
          <p className="mt-2 text-sm text-muted-foreground">Error tracking and log correlation, with AI that explains and fixes.</p>
        </div>
        <nav className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground" aria-label="Footer">
          <Link to="/docs" className="hover:text-foreground">
            Docs
          </Link>
          <Link to="/login" className="hover:text-foreground">
            Log in
          </Link>
          <Link to="/signup" className="hover:text-foreground">
            Sign up
          </Link>
        </nav>
      </div>
    </footer>
  );
}
