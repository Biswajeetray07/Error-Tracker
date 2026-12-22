import { Router, type Request, type Response } from "express";
import mongoose, { Types } from "mongoose";
import { z } from "zod";
import { authRepository } from "../auth/auth.repository.js";
import { authService } from "../auth/auth.service.js";
import { adminEmailList, authConfig, isAdminEmail } from "../config.js";
import { formatIssues } from "../ingest/schemas.js";
import { authenticate } from "../middleware/authenticate.js";
import { forgetProject } from "../middleware/api-key-auth.js";
import { requireAdmin } from "../middleware/require-admin.js";
import {
  AdminActionModel,
  AlertModel,
  AuthSessionModel,
  EventModel,
  FixModel,
  IssueModel,
  LogEntryModel,
  PasswordResetModel,
  PendingRegistrationModel,
  ProjectModel,
  UserModel,
  type AdminAction,
} from "../models/index.js";
import { agentQueue, aiQueue, eventsQueue, logsQueue } from "../queues.js";
import { isRedisReady } from "../redis.js";
import { deleteProjectAndData } from "../services/project-data.js";

/**
 * Admin dashboard API, mounted at /api/admin. Signed-in admins only (everyone else: 404).
 * Admins = the emails in ADMIN_EMAILS (.env). Accounts (disable, sign out, verify, password
 * reset, delete), usage per user and
 * project, pausing a project's ingestion, system health, and an audit log of every action.
 */
export const adminRouter = Router();
adminRouter.use(authenticate, requireAdmin);

const PAGE_SIZE = 25;
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isObjectId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{24}$/i.test(id);

function pageParam(req: Request): number {
  const page = Number(req.query["page"] ?? 1);
  return Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : 1;
}

function queryText(req: Request, name: string): string {
  const value = req.query[name];
  return typeof value === "string" ? value.trim().slice(0, 200) : "";
}

/** Writes one audit log entry */
async function audit(
  req: Request,
  action: AdminAction,
  target: { type: "user" | "project"; id: Types.ObjectId; label: string },
  details: string | null = null,
) {
  await AdminActionModel.create({
    adminId: req.user!.id,
    adminEmail: req.user!.email,
    action,
    targetType: target.type,
    targetId: target.id,
    targetLabel: target.label,
    details,
  });
}

// --- Usage numbers ---------------------------------------------------------------

/** count per project of documents received since `since` (uses the receivedAt index) */
async function countByProject(
  model: typeof EventModel | typeof LogEntryModel,
  since: Date,
  projectIds?: Types.ObjectId[],
): Promise<Map<string, number>> {
  const match: Record<string, unknown> = { receivedAt: { $gte: since } };
  if (projectIds) match["projectId"] = { $in: projectIds };
  const rows = await (model as typeof EventModel).aggregate<{ _id: Types.ObjectId; n: number }>([
    { $match: match },
    { $group: { _id: "$projectId", n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
}

/** Per project: issues, open issues, last error */
async function issueStatsByProject(projectIds: Types.ObjectId[]) {
  const rows = await IssueModel.aggregate<{ _id: Types.ObjectId; issues: number; open: number; lastSeen: Date }>([
    { $match: { projectId: { $in: projectIds } } },
    {
      $group: {
        _id: "$projectId",
        issues: { $sum: 1 },
        open: { $sum: { $cond: [{ $eq: ["$status", "unresolved"] }, 1, 0] } },
        lastSeen: { $max: "$lastSeen" },
      },
    },
  ]);
  return new Map(rows.map((r) => [String(r._id), r]));
}

interface ProjectLike {
  _id: Types.ObjectId;
  name: string;
  ownerId?: Types.ObjectId | null;
  createdAt?: Date;
  ingestPausedAt?: Date | null;
  github?: { repo?: string | null } | null;
}

/** The projects with their usage: events 24 h / 7 d, logs 7 d, issues, last error */
async function projectsWithUsage(projects: ProjectLike[]) {
  const ids = projects.map((p) => p._id);
  const now = Date.now();
  const [events24h, events7d, logs7d, issues] = await Promise.all([
    countByProject(EventModel, new Date(now - DAY), ids),
    countByProject(EventModel, new Date(now - 7 * DAY), ids),
    countByProject(LogEntryModel, new Date(now - 7 * DAY), ids),
    issueStatsByProject(ids),
  ]);
  return projects.map((p) => {
    const id = String(p._id);
    const stats = issues.get(id);
    return {
      id,
      name: p.name,
      ownerId: p.ownerId ? String(p.ownerId) : null,
      createdAt: p.createdAt ?? null,
      paused: Boolean(p.ingestPausedAt),
      pausedAt: p.ingestPausedAt ?? null,
      repo: p.github?.repo ?? null,
      events24h: events24h.get(id) ?? 0,
      events7d: events7d.get(id) ?? 0,
      logs7d: logs7d.get(id) ?? 0,
      issues: stats?.issues ?? 0,
      openIssues: stats?.open ?? 0,
      lastErrorAt: stats?.lastSeen ?? null,
    };
  });
}

async function queueCounts() {
  if (!isRedisReady()) return null;
  const types = ["waiting", "active", "failed", "delayed"] as const;
  try {
    const [events, logs, ai, agent] = await Promise.all(
      [eventsQueue, logsQueue, aiQueue, agentQueue].map((q) => q.get().getJobCounts(...types)),
    );
    return { events, logs, ai, agent };
  } catch {
    return null;
  }
}

function userView(u: {
  _id: unknown;
  email: string;
  name?: string | null;
  isEmailVerified?: boolean | null;
  disabledAt?: Date | null;
  disabledReason?: string | null;
  createdAt?: Date;
}) {
  return {
    id: String(u._id),
    email: u.email,
    name: u.name ?? null,
    role: isAdminEmail(u.email) ? "admin" : "user",
    verified: Boolean(u.isEmailVerified),
    disabled: Boolean(u.disabledAt),
    disabledAt: u.disabledAt ?? null,
    disabledReason: u.disabledReason ?? null,
    createdAt: u.createdAt ?? null,
  };
}

// --- Overview ----------------------------------------------------------------------

adminRouter.get("/overview", async (_req, res) => {
  const now = Date.now();
  const day = new Date(now - DAY);
  const week = new Date(now - 7 * DAY);

  const [
    users,
    verified,
    admins,
    disabled,
    newUsers7d,
    projects,
    paused,
    events24h,
    events7d,
    logs24h,
    logs7d,
    issues,
    openIssues,
    aiDone,
    aiFailed,
    fixesByStatus,
    alertsByStatus,
    eventsPerDay,
    logsPerDay,
    topProjects,
    queues,
  ] = await Promise.all([
    UserModel.countDocuments({}),
    UserModel.countDocuments({ isEmailVerified: true }),
    UserModel.countDocuments({ email: { $in: adminEmailList } }),
    UserModel.countDocuments({ disabledAt: { $ne: null } }),
    UserModel.countDocuments({ createdAt: { $gte: week } }),
    ProjectModel.countDocuments({}),
    ProjectModel.countDocuments({ ingestPausedAt: { $ne: null } }),
    EventModel.countDocuments({ receivedAt: { $gte: day } }),
    EventModel.countDocuments({ receivedAt: { $gte: week } }),
    LogEntryModel.countDocuments({ receivedAt: { $gte: day } }),
    LogEntryModel.countDocuments({ receivedAt: { $gte: week } }),
    IssueModel.countDocuments({}),
    IssueModel.countDocuments({ status: "unresolved" }),
    IssueModel.countDocuments({ "ai.status": "done" }),
    IssueModel.countDocuments({ "ai.status": "failed" }),
    FixModel.aggregate<{ _id: string; n: number }>([{ $group: { _id: "$status", n: { $sum: 1 } } }]),
    AlertModel.aggregate<{ _id: string; n: number }>([
      { $match: { createdAt: { $gte: week } } },
      { $group: { _id: "$status", n: { $sum: 1 } } },
    ]),
    perDay(EventModel, week),
    perDay(LogEntryModel, week),
    countByProject(EventModel, week),
    queueCounts(),
  ]);

  // The 5 projects that sent the most errors this week, with their owners
  const top = [...topProjects.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const topDocs = await ProjectModel.find({ _id: { $in: top.map(([id]) => id) } }, { name: 1, ownerId: 1 }).lean();
  const owners = await UserModel.find({ _id: { $in: topDocs.map((p) => p.ownerId).filter(Boolean) } }, { email: 1 }).lean();
  const ownerEmail = new Map(owners.map((o) => [String(o._id), o.email]));

  const fixes = Object.fromEntries(fixesByStatus.map((r) => [r._id, r.n])) as Record<string, number>;
  const alerts = Object.fromEntries(alertsByStatus.map((r) => [r._id, r.n])) as Record<string, number>;

  // The last 7 days, oldest first, days without data included
  const days = Array.from({ length: 7 }, (_, i) => new Date(now - (6 - i) * DAY).toISOString().slice(0, 10));
  const recentSignups = await UserModel.find({}, { email: 1, name: 1, createdAt: 1, isEmailVerified: 1, disabledAt: 1 })
    .sort({ createdAt: -1 })
    .limit(5)
    .lean();

  res.json({
    users: { total: users, verified, admins, disabled, new7d: newUsers7d },
    projects: { total: projects, paused },
    usage: { events24h, events7d, logs24h, logs7d, issues, openIssues },
    perDay: days.map((d) => ({ day: d, events: eventsPerDay.get(d) ?? 0, logs: logsPerDay.get(d) ?? 0 })),
    ai: {
      analysesDone: aiDone,
      analysesFailed: aiFailed,
      fixes: Object.values(fixes).reduce((a, b) => a + b, 0),
      prsOpened: (fixes["pr_ready"] ?? 0) + (fixes["merged"] ?? 0) + (fixes["confirmed"] ?? 0) + (fixes["regressed"] ?? 0),
      merged: (fixes["merged"] ?? 0) + (fixes["confirmed"] ?? 0) + (fixes["regressed"] ?? 0),
      confirmed: fixes["confirmed"] ?? 0,
      failed: (fixes["failed"] ?? 0) + (fixes["not_fixed"] ?? 0),
      byStatus: fixes,
    },
    alerts7d: { sent: alerts["sent"] ?? 0, failed: alerts["failed"] ?? 0, pending: alerts["pending"] ?? 0 },
    topProjects: top.map(([id, events]) => {
      const doc = topDocs.find((p) => String(p._id) === id);
      return { id, name: doc?.name ?? "(deleted)", owner: doc?.ownerId ? (ownerEmail.get(String(doc.ownerId)) ?? null) : null, events7d: events };
    }),
    recentSignups: recentSignups.map(userView),
    system: {
      db: mongoose.connection.readyState === 1 ? "up" : "down",
      redis: isRedisReady() ? "up" : "down",
      mail: authConfig.mailEnabled ? "set up" : "not set up",
      queues,
    },
  });
});

/** Documents received per day (UTC) since `since` */
async function perDay(model: typeof EventModel | typeof LogEntryModel, since: Date): Promise<Map<string, number>> {
  const rows = await (model as typeof EventModel).aggregate<{ _id: string; n: number }>([
    { $match: { receivedAt: { $gte: since } } },
    { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$receivedAt" } }, n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [r._id, r.n]));
}

// --- Users ---------------------------------------------------------------------------

adminRouter.get("/users", async (req, res) => {
  const page = pageParam(req);
  const q = queryText(req, "q");
  const filter = queryText(req, "filter");

  const match: Record<string, unknown> = {};
  if (q) {
    const pattern = new RegExp(escapeRegex(q), "i");
    match["$or"] = [{ email: pattern }, { name: pattern }];
  }
  if (filter === "admins") match["email"] = { $in: adminEmailList };
  if (filter === "disabled") match["disabledAt"] = { $ne: null };
  if (filter === "unverified") match["isEmailVerified"] = { $ne: true };

  const [total, users] = await Promise.all([
    UserModel.countDocuments(match),
    UserModel.find(match).sort({ createdAt: -1 }).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean(),
  ]);

  const userIds = users.map((u) => u._id);
  const now = new Date();
  const [projects, sessions] = await Promise.all([
    ProjectModel.find({ ownerId: { $in: userIds } }, { ownerId: 1 }).lean(),
    AuthSessionModel.aggregate<{ _id: Types.ObjectId; lastSignIn: Date; active: number }>([
      { $match: { userId: { $in: userIds } } },
      {
        $group: {
          _id: "$userId",
          lastSignIn: { $max: "$createdAt" },
          active: { $sum: { $cond: [{ $and: [{ $eq: ["$revokedAt", null] }, { $gt: ["$expiresAt", now] }] }, 1, 0] } },
        },
      },
    ]),
  ]);
  const events7d = await countByProject(EventModel, new Date(Date.now() - 7 * DAY), projects.map((p) => p._id));
  const sessionsByUser = new Map(sessions.map((s) => [String(s._id), s]));

  res.json({
    page,
    limit: PAGE_SIZE,
    total,
    users: users.map((u) => {
      const id = String(u._id);
      const own = projects.filter((p) => String(p.ownerId) === id);
      const s = sessionsByUser.get(id);
      return {
        ...userView(u),
        projects: own.length,
        events7d: own.reduce((sum, p) => sum + (events7d.get(String(p._id)) ?? 0), 0),
        // Each sign-in and each token refresh makes a session: the latest is when it was last active
        lastActiveAt: s?.lastSignIn ?? null,
        activeSessions: s?.active ?? 0,
      };
    }),
  });
});

adminRouter.get("/users/:userId", async (req, res) => {
  const userId = req.params["userId"];
  if (!isObjectId(userId)) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  const user = await UserModel.findById(userId).lean();
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  const now = new Date();
  const [projects, sessions, actions, fixes] = await Promise.all([
    ProjectModel.find({ ownerId: user._id }).sort({ createdAt: -1 }).lean(),
    AuthSessionModel.find({ userId: user._id, revokedAt: null, expiresAt: { $gt: now } })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
    AdminActionModel.find({ targetId: user._id }).sort({ createdAt: -1 }).limit(20).lean(),
    FixModel.countDocuments({ projectId: { $in: (await ProjectModel.find({ ownerId: user._id }, { _id: 1 }).lean()).map((p) => p._id) } }),
  ]);

  res.json({
    user: userView(user),
    projects: await projectsWithUsage(projects),
    fixes,
    sessions: sessions.map((s) => ({
      id: String(s._id),
      userAgent: s.userAgent ?? null,
      ipAddress: s.ipAddress ?? null,
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
    })),
    actions: actions.map(actionView),
  });
});

/**
 * Loads the target user of an action. `notAdmin`: refused for admin accounts (yours included),
 * so an admin can't be locked out from the app: change ADMIN_EMAILS in .env for that.
 */
async function targetUser(req: Request, res: Response, { notAdmin }: { notAdmin: boolean }) {
  const userId = req.params["userId"];
  if (!isObjectId(userId)) {
    res.status(404).json({ error: "User not found" });
    return null;
  }
  const user = await UserModel.findById(userId).lean();
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return null;
  }
  if (notAdmin && isAdminEmail(user.email)) {
    res.status(400).json({ error: "Admin accounts can't be disabled or deleted here (remove the email from ADMIN_EMAILS in .env first)" });
    return null;
  }
  return user;
}

const ReasonSchema = z.object({ reason: z.string().trim().max(300).optional() });

// Disable: cannot sign in, every session and access token stops working at once
adminRouter.post("/users/:userId/disable", async (req, res) => {
  const parsed = ReasonSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request", issues: formatIssues(parsed.error) });
    return;
  }
  const user = await targetUser(req, res, { notAdmin: true });
  if (!user) return;
  const reason = parsed.data.reason || null;
  await UserModel.updateOne({ _id: user._id }, { $set: { disabledAt: new Date(), disabledReason: reason } });
  await authRepository.revokeAllUserSessions(String(user._id));
  await audit(req, "user.disable", { type: "user", id: user._id, label: user.email }, reason);
  res.json({ ok: true });
});

adminRouter.post("/users/:userId/enable", async (req, res) => {
  const user = await targetUser(req, res, { notAdmin: false });
  if (!user) return;
  await UserModel.updateOne({ _id: user._id }, { $set: { disabledAt: null, disabledReason: null } });
  await audit(req, "user.enable", { type: "user", id: user._id, label: user.email });
  res.json({ ok: true });
});

// Sign out everywhere: every device must log in again
adminRouter.post("/users/:userId/sign-out", async (req, res) => {
  const user = await targetUser(req, res, { notAdmin: false });
  if (!user) return;
  await authRepository.revokeAllUserSessions(String(user._id));
  await audit(req, "user.sign_out", { type: "user", id: user._id, label: user.email });
  res.json({ ok: true });
});

// Mark the email verified (e.g. an account made before sign-up codes existed)
adminRouter.post("/users/:userId/verify-email", async (req, res) => {
  const user = await targetUser(req, res, { notAdmin: false });
  if (!user) return;
  await UserModel.updateOne({ _id: user._id, isEmailVerified: { $ne: true } }, { $set: { isEmailVerified: true, verifiedAt: new Date() } });
  await audit(req, "user.verify_email", { type: "user", id: user._id, label: user.email });
  res.json({ ok: true });
});

// Emails the user a password-reset code (same flow as "Forgot password")
adminRouter.post("/users/:userId/send-password-reset", async (req, res) => {
  const user = await targetUser(req, res, { notAdmin: false });
  if (!user) return;
  if (!authConfig.mailEnabled) {
    res.status(400).json({ error: "Email is not set up on this server (MAIL_USER, MAIL_PASS)" });
    return;
  }
  await authService.forgotPassword({ email: user.email });
  await audit(req, "user.send_password_reset", { type: "user", id: user._id, label: user.email });
  res.json({ ok: true, message: "A password-reset code was sent (unless one was sent less than a minute ago)." });
});

const ConfirmSchema = z.object({ confirm: z.string() });

// Deletes the account, its projects and all their data. The admin types the email to confirm.
adminRouter.delete("/users/:userId", async (req, res) => {
  const parsed = ConfirmSchema.safeParse(req.body ?? {});
  const user = await targetUser(req, res, { notAdmin: true });
  if (!user) return;
  if (!parsed.success || parsed.data.confirm.trim().toLowerCase() !== user.email) {
    res.status(400).json({ error: "Type the user's email to confirm" });
    return;
  }
  const projects = await ProjectModel.find({ ownerId: user._id }, { apiKey: 1, name: 1 }).lean();
  for (const project of projects) await deleteProjectAndData(project);
  await Promise.all([
    AuthSessionModel.deleteMany({ userId: user._id }),
    PasswordResetModel.deleteMany({ userId: user._id }),
    PendingRegistrationModel.deleteMany({ email: user.email }),
    UserModel.deleteOne({ _id: user._id }),
  ]);
  await audit(req, "user.delete", { type: "user", id: user._id, label: user.email }, `${projects.length} project(s) deleted`);
  res.json({ ok: true, projectsDeleted: projects.length });
});

// --- Projects ------------------------------------------------------------------------

adminRouter.get("/projects", async (req, res) => {
  const page = pageParam(req);
  const q = queryText(req, "q");
  const filter = queryText(req, "filter");

  const match: Record<string, unknown> = {};
  if (q) match["name"] = new RegExp(escapeRegex(q), "i");
  if (filter === "paused") match["ingestPausedAt"] = { $ne: null };

  const [total, projects] = await Promise.all([
    ProjectModel.countDocuments(match),
    ProjectModel.find(match, { name: 1, ownerId: 1, createdAt: 1, ingestPausedAt: 1, "github.repo": 1 })
      .sort({ createdAt: -1 })
      .skip((page - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE)
      .lean(),
  ]);
  const owners = await UserModel.find({ _id: { $in: projects.map((p) => p.ownerId).filter(Boolean) } }, { email: 1 }).lean();
  const ownerEmail = new Map(owners.map((o) => [String(o._id), o.email]));

  res.json({
    page,
    limit: PAGE_SIZE,
    total,
    projects: (await projectsWithUsage(projects)).map((p) => ({ ...p, ownerEmail: p.ownerId ? (ownerEmail.get(p.ownerId) ?? null) : null })),
  });
});

async function targetProject(req: Request, res: Response) {
  const projectId = req.params["projectId"];
  const project = isObjectId(projectId) ? await ProjectModel.findById(projectId, { name: 1, apiKey: 1, ingestPausedAt: 1 }).lean() : null;
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return null;
  }
  return project;
}

// Pause: the SDK's events and logs for this project are refused (403) until resumed
adminRouter.post("/projects/:projectId/pause", async (req, res) => {
  const parsed = ReasonSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request", issues: formatIssues(parsed.error) });
    return;
  }
  const project = await targetProject(req, res);
  if (!project) return;
  await ProjectModel.updateOne({ _id: project._id }, { $set: { ingestPausedAt: new Date() } });
  forgetProject(project._id.toString());
  await audit(req, "project.pause_ingest", { type: "project", id: project._id, label: project.name }, parsed.data.reason || null);
  res.json({ ok: true });
});

adminRouter.post("/projects/:projectId/resume", async (req, res) => {
  const project = await targetProject(req, res);
  if (!project) return;
  await ProjectModel.updateOne({ _id: project._id }, { $set: { ingestPausedAt: null } });
  forgetProject(project._id.toString());
  await audit(req, "project.resume_ingest", { type: "project", id: project._id, label: project.name });
  res.json({ ok: true });
});

// Deletes the project and all its data. The admin types the project's name to confirm.
adminRouter.delete("/projects/:projectId", async (req, res) => {
  const parsed = ConfirmSchema.safeParse(req.body ?? {});
  const project = await targetProject(req, res);
  if (!project) return;
  if (!parsed.success || parsed.data.confirm.trim() !== project.name) {
    res.status(400).json({ error: "Type the project's name to confirm" });
    return;
  }
  await deleteProjectAndData(project);
  await audit(req, "project.delete", { type: "project", id: project._id, label: project.name });
  res.json({ ok: true });
});

// --- Audit log -----------------------------------------------------------------------

function actionView(a: {
  _id: unknown;
  adminEmail: string;
  action: string;
  targetType: string;
  targetId: unknown;
  targetLabel: string;
  details?: string | null;
  createdAt?: Date;
}) {
  return {
    id: String(a._id),
    admin: a.adminEmail,
    action: a.action,
    targetType: a.targetType,
    targetId: String(a.targetId),
    targetLabel: a.targetLabel,
    details: a.details ?? null,
    at: a.createdAt ?? null,
  };
}

adminRouter.get("/audit", async (req, res) => {
  const page = pageParam(req);
  const [total, actions] = await Promise.all([
    AdminActionModel.countDocuments({}),
    AdminActionModel.find({}).sort({ createdAt: -1 }).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean(),
  ]);
  res.json({ page, limit: PAGE_SIZE, total, actions: actions.map(actionView) });
});
