import { Route, Routes } from "react-router";
import { AdminLayout } from "./components/AdminLayout";
import { Layout, RequireAuth } from "./components/Layout";
import { ProjectLayout } from "./components/ProjectLayout";
import { GitHubCallbackPage } from "./pages/GitHubCallbackPage";
import { IssueDetailPage } from "./pages/IssueDetailPage";
import { IssuesPage } from "./pages/IssuesPage";
import { AccountPage } from "./pages/AccountPage";
import { ForgotPasswordPage } from "./pages/ForgotPasswordPage";
import { LoginPage } from "./pages/LoginPage";
import { SignupPage } from "./pages/SignupPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { ProjectsPage } from "./pages/ProjectsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { StartPage } from "./pages/StartPage";
import { AdminAuditPage } from "./pages/admin/AdminAuditPage";
import { AdminOverviewPage } from "./pages/admin/AdminOverviewPage";
import { AdminProjectsPage } from "./pages/admin/AdminProjectsPage";
import { AdminUserPage } from "./pages/admin/AdminUserPage";
import { AdminUsersPage } from "./pages/admin/AdminUsersPage";

// URL map. /projects/:projectId/issues/:issueId must stay as it is: alert
// messages link to it (backend/src/alerts/deliver.ts, issueUrl).
export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/signup" element={<SignupPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route index element={<ProjectsPage />} />
        <Route path="projects/:projectId" element={<ProjectLayout />}>
          <Route index element={<IssuesPage />} />
          <Route path="issues/:issueId" element={<IssueDetailPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>
        {/* "Connect with GitHub" comes back here (via the API's /api/github/callback) */}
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
        <Route path="github/callback" element={<GitHubCallbackPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
