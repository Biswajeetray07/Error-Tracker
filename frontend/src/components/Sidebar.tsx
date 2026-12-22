import {
  CircleAlert,
  FolderKanban,
  LayoutDashboard,
  LayoutGrid,
  ScrollText,
  Settings,
  Users,
  type LucideIcon,
} from "lucide-react";
import { Link, NavLink, useLocation, useMatch } from "react-router";
import { cn } from "../lib/utils";
import { Logo } from "./Logo";

function NavItem({ to, icon: Icon, children, end = false }: { to: string; icon: LucideIcon; children: string; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cn(
          "group flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors",
          isActive ? "bg-brand/10 text-foreground ring-1 ring-brand/15 ring-inset" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
        )
      }
    >
      {({ isActive }) => (
        <>
          <Icon className={cn("h-4 w-4 shrink-0", isActive ? "text-brand" : "text-faint group-hover:text-muted-foreground")} aria-hidden />
          {children}
        </>
      )}
    </NavLink>
  );
}

function SectionTitle({ children }: { children: string }) {
  return <p className="px-2.5 pt-4 pb-1.5 text-[11px] font-medium tracking-wide text-faint uppercase">{children}</p>;
}

/** Left side of the app: the project switcher and that project's pages, or the admin pages */
export function Sidebar() {
  const location = useLocation();
  const projectMatch = useMatch("/projects/:projectId/*");
  const projectId = projectMatch?.params.projectId;
  const inAdmin = location.pathname.startsWith("/admin");

  return (
    <div className="flex h-full flex-col px-3 py-3">
      <Link to="/projects" className="mb-4 flex h-8 items-center px-1.5">
        <Logo />
      </Link>

      {inAdmin ? (
        <nav className="space-y-0.5" aria-label="Admin">
          <SectionTitle>Admin</SectionTitle>
          <NavItem to="/admin" end icon={LayoutDashboard}>
            Overview
          </NavItem>
          <NavItem to="/admin/users" icon={Users}>
            Users
          </NavItem>
          <NavItem to="/admin/projects" icon={FolderKanban}>
            Projects
          </NavItem>
          <NavItem to="/admin/audit" icon={ScrollText}>
            Audit log
          </NavItem>
        </nav>
      ) : (
        <>
          <nav className="space-y-0.5" aria-label="Project">
            {projectId && (
              <>
                <SectionTitle>Project</SectionTitle>
                <NavItem to={`/projects/${projectId}`} end icon={CircleAlert}>
                  Issues
                </NavItem>
                <NavItem to={`/projects/${projectId}/settings`} icon={Settings}>
                  Settings & setup
                </NavItem>
              </>
            )}
            <SectionTitle>Workspace</SectionTitle>
            <NavItem to="/projects" end icon={LayoutGrid}>
              All projects
            </NavItem>
          </nav>
        </>
      )}

      <p className="mt-auto px-2.5 pt-4 text-xs text-faint">Tracewise · error tracking with AI fixes</p>
    </div>
  );
}
