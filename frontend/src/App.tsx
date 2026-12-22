import { lazy, Suspense, type ComponentType } from "react";
import { Route, Routes } from "react-router";
import { RequireAuth } from "./components/RequireAuth";
import { LandingPage } from "./pages/LandingPage";

// Only the landing page is in the first download. Everything else loads its own code when opened:
// the dashboard shell, each page, the docs, sign-in, admin, ...
const page = <T,>(load: () => Promise<T>, pick: (m: T) => ComponentType) => lazy(() => load().then((m) => ({ default: pick(m) })));

const Layout = page(() => import("./components/Layout"), (m) => m.Layout);
const ProjectLayout = page(() => import("./components/ProjectLayout"), (m) => m.ProjectLayout);
const ProjectsPage = page(() => import("./pages/ProjectsPage"), (m) => m.ProjectsPage);
const IssuesPage = page(() => import("./pages/IssuesPage"), (m) => m.IssuesPage);
const IssueDetailPage = page(() => import("./pages/IssueDetailPage"), (m) => m.IssueDetailPage);
const SetupPage = page(() => import("./pages/SetupPage"), (m) => m.SetupPage);
const SettingsPage = page(() => import("./pages/SettingsPage"), (m) => m.SettingsPage);
const AccountPage = page(() => import("./pages/AccountPage"), (m) => m.AccountPage);
const StartPage = page(() => import("./pages/StartPage"), (m) => m.StartPage);
const GitHubCallbackPage = page(() => import("./pages/GitHubCallbackPage"), (m) => m.GitHubCallbackPage);
const NotFoundPage = page(() => import("./pages/NotFoundPage"), (m) => m.NotFoundPage);
const DocsPage = page(() => import("./pages/DocsPage"), (m) => m.DocsPage);
const LoginPage = page(() => import("./pages/LoginPage"), (m) => m.LoginPage);
const SignupPage = page(() => import("./pages/SignupPage"), (m) => m.SignupPage);
const ForgotPasswordPage = page(() => import("./pages/ForgotPasswordPage"), (m) => m.ForgotPasswordPage);
const AdminLayout = page(() => import("./components/AdminLayout"), (m) => m.AdminLayout);
const AdminAuditPage = page(() => import("./pages/admin/AdminAuditPage"), (m) => m.AdminAuditPage);
const AdminOverviewPage = page(() => import("./pages/admin/AdminOverviewPage"), (m) => m.AdminOverviewPage);
const AdminProjectsPage = page(() => import("./pages/admin/AdminProjectsPage"), (m) => m.AdminProjectsPage);
const AdminUserPage = page(() => import("./pages/admin/AdminUserPage"), (m) => m.AdminUserPage);
const AdminUsersPage = page(() => import("./pages/admin/AdminUsersPage"), (m) => m.AdminUsersPage);

// URL map. /projects/:projectId/issues/:issueId must stay as it is: alert
// messages link to it (backend/src/alerts/deliver.ts, issueUrl).
export default function App() {
  return (
    // While a page's code loads: nothing (it takes a moment); signed-in pages have their own placeholder in Layout
    <Suspense fallback={null}>
      <Routes>
        {/* Public */}
        <Route path="/" element={<LandingPage />} />
        <Route path="/docs" element={<DocsPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />

        {/* Signed in */}
        <Route
          element={
            <RequireAuth>
              <Layout />
            </RequireAuth>
          }
        >
          <Route path="projects" element={<ProjectsPage />} />
          <Route path="projects/:projectId" element={<ProjectLayout />}>
            <Route index element={<IssuesPage />} />
            <Route path="issues/:issueId" element={<IssueDetailPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="setup" element={<SetupPage />} />
          </Route>
          <Route path="account" element={<AccountPage />} />
          {/* After login, admins choose: their own projects or the admin dashboard */}
          <Route path="start" element={<StartPage />} />
          {/* Admins only (AdminLayout shows "Page not found" to everyone else) */}
          <Route path="admin" element={<AdminLayout />}>
            <Route index element={<AdminOverviewPage />} />
            <Route path="users" element={<AdminUsersPage />} />
            <Route path="users/:userId" element={<AdminUserPage />} />
            <Route path="projects" element={<AdminProjectsPage />} />
            <Route path="audit" element={<AdminAuditPage />} />
          </Route>
          {/* "Connect with GitHub" comes back here (via the API's /api/github/callback) */}
          <Route path="github/callback" element={<GitHubCallbackPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </Suspense>
  );
}
