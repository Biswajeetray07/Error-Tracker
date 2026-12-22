import { Menu as MenuIcon, X } from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import { Link, Outlet, useLocation, useMatch } from "react-router";
import { useAuth } from "../auth/context";
import { cn } from "../lib/utils";
import { AccountMenu } from "./AccountMenu";
import { ErrorBoundary } from "./ErrorBoundary";
import { Logo } from "./Logo";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { Sidebar } from "./Sidebar";
import { ThemeToggle } from "./ThemeToggle";
import { Loading } from "./ui";

/** For admins: switch between their own projects and the admin dashboard */
function AreaSwitch({ inAdmin }: { inAdmin: boolean }) {
  const item = (active: boolean) =>
    cn("rounded-md px-2.5 py-1 text-sm font-medium transition-colors", active ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground");
  return (
    <nav className="hidden rounded-lg bg-muted p-0.5 sm:flex" aria-label="Switch area">
      <Link to="/projects" className={item(!inAdmin)}>
        My projects
      </Link>
      <Link to="/admin" className={item(inAdmin)}>
        Admin
      </Link>
    </nav>
  );
}

/**
 * The signed-in app: sidebar on the left (a slide-out panel on phones), top bar with the
 * theme switch and account menu, and the page.
 */
export function Layout() {
  const { user } = useAuth();
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const projectMatch = useMatch("/projects/:projectId/*");
  const inAdmin = location.pathname.startsWith("/admin");

  // The phone menu closes with Esc, and when a link or menu item in it is chosen (onClick below)
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDrawerOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="sticky top-0 hidden h-screen border-r border-border bg-card/50 lg:block">
        <Sidebar />
      </aside>

      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 animate-fade-in bg-black/40 backdrop-blur-[2px]" onClick={() => setDrawerOpen(false)} />
          <aside
            className="absolute inset-y-0 left-0 w-64 animate-slide-in border-r border-border bg-background shadow-xl"
            onClick={(e) => {
              if ((e.target as HTMLElement).closest('a, [role="menuitem"]')) setDrawerOpen(false);
            }}
          >
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="absolute top-3 right-3 grid h-8 w-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="Close menu"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
            <Sidebar />
          </aside>
        </div>
      )}

      <div className="relative min-w-0">
        {/* A soft teal glow behind the top of every page */}
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-80 bg-[radial-gradient(60%_100%_at_50%_0%,color-mix(in_oklab,var(--brand)_9%,transparent),transparent)]"
          aria-hidden
        />
        <header className="sticky top-0 z-20 border-b border-border bg-background/80 backdrop-blur-md">
          <div className="flex h-14 items-center gap-2 px-4 sm:px-6 lg:px-8">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="grid h-8 w-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
              aria-label="Open menu"
            >
              <MenuIcon className="h-5 w-5" aria-hidden />
            </button>
            <Link to="/projects" className="lg:hidden" aria-label="Your projects">
              <Logo withName={false} />
            </Link>
            {/* Which project you are in, and a jump to another (not in the admin area) */}
            {!inAdmin && (
              <>
                <span className="hidden text-faint select-none sm:inline lg:hidden" aria-hidden>
                  /
                </span>
                <ProjectSwitcher projectId={projectMatch?.params.projectId} />
              </>
            )}
            <div className="ml-auto flex items-center gap-2">
              {user?.role === "admin" && <AreaSwitch inAdmin={inAdmin} />}
              <ThemeToggle />
              <AccountMenu />
            </div>
          </div>
        </header>
        <main className="relative mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 lg:px-10 lg:py-10">
          <ErrorBoundary key={location.pathname}>
            <Suspense fallback={<Loading />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
}
