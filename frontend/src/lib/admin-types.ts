// Shapes returned by the backend's /api/admin routes (backend/src/routes/admin.ts).
// Dates arrive as ISO strings.

export interface AdminUser {
  id: string;
  email: string;
  name: string | null;
  role: "user" | "admin";
  verified: boolean;
  disabled: boolean;
  disabledAt: string | null;
  disabledReason: string | null;
  createdAt: string | null;
}

/** A row of GET /api/admin/users */
export interface AdminUserRow extends AdminUser {
  projects: number;
  events7d: number;
  /** Latest sign-in or token refresh */
  lastActiveAt: string | null;
  activeSessions: number;
}

export interface AdminProject {
  id: string;
  name: string;
  ownerId: string | null;
  createdAt: string | null;
  paused: boolean;
  pausedAt: string | null;
  repo: string | null;
  events24h: number;
  events7d: number;
  logs7d: number;
  issues: number;
  openIssues: number;
  lastErrorAt: string | null;
}

/** A row of GET /api/admin/projects */
export interface AdminProjectRow extends AdminProject {
  ownerEmail: string | null;
}

export interface AdminActionEntry {
  id: string;
  admin: string;
  action: string;
  targetType: "user" | "project";
  targetId: string;
  targetLabel: string;
  details: string | null;
  at: string | null;
}

export interface AdminSession {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  expiresAt: string;
}

/** GET /api/admin/users/:userId */
export interface AdminUserDetail {
  user: AdminUser;
  projects: AdminProject[];
  fixes: number;
  sessions: AdminSession[];
  actions: AdminActionEntry[];
}

export type QueueCounts = Record<"waiting" | "active" | "failed" | "delayed", number>;

/** GET /api/admin/overview */
export interface AdminOverview {
  users: { total: number; verified: number; admins: number; disabled: number; new7d: number };
  projects: { total: number; paused: number };
  usage: { events24h: number; events7d: number; logs24h: number; logs7d: number; issues: number; openIssues: number };
  perDay: { day: string; events: number; logs: number }[];
  ai: {
    analysesDone: number;
    analysesFailed: number;
    fixes: number;
    prsOpened: number;
    merged: number;
    confirmed: number;
    failed: number;
    byStatus: Record<string, number>;
  };
  alerts7d: { sent: number; failed: number; pending: number };
  topProjects: { id: string; name: string; owner: string | null; events7d: number }[];
  recentSignups: AdminUser[];
  system: {
    db: "up" | "down";
    redis: "up" | "down";
    mail: string;
    queues: Record<"events" | "logs" | "ai" | "agent", QueueCounts> | null;
  };
}

export interface Paged {
  page: number;
  limit: number;
  total: number;
}

/** Audit log wording */
export const ACTION_LABELS: Record<string, string> = {
  "user.disable": "Disabled account",
  "user.enable": "Enabled account",
  "user.sign_out": "Signed out everywhere",
  "user.verify_email": "Marked email verified",
  "user.send_password_reset": "Sent password reset",
  "user.delete": "Deleted account",
  "project.pause_ingest": "Paused project",
  "project.resume_ingest": "Resumed project",
  "project.delete": "Deleted project",
};
