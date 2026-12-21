import { Router, type Response } from "express";
import { z } from "zod";
import { requireAuth, requireProjectOwner } from "../middleware/require-auth.js";
import { forgetApiKey } from "../middleware/api-key-auth.js";
import {
  AlertModel,
  EventModel,
  ISSUE_STATUSES,
  IssueModel,
  ProjectModel,
  generateApiKey,
} from "../models/index.js";
import { formatIssues } from "../ingest/schemas.js";
import { getEventContext } from "../services/event-context.js";
import { sendTestAlert } from "../alerts/deliver.js";
import { markAiPending } from "../ai/analyze.js";
import { aiConfig, config } from "../config.js";
import { checkConnection, isValidBranch, looksLikeGitHubToken, normalizeRootDir, parseRepo } from "../github/connection.js";
import { decryptSecret, encryptSecret } from "../github/secrets.js";
import { aiJobId } from "../jobs.js";
import { aiQueue } from "../queues.js";

/**
 * Read/manage API for the dashboard. Every route needs a login session
 * (cookie), and every /projects/:projectId route checks that the logged-in
 * user owns the project.
 *
 * SECURITY: these routes never accept the SDK's x-api-key. That key is
 * visible inside browser apps; it may only SEND data (see /api/v1).
 */
export const dashboardRouter = Router();
dashboardRouter.use(requireAuth);

// --- Helpers -------------------------------------------------------------------

const isObjectId = (id: string) => /^[0-9a-f]{24}$/i.test(id);

/** Escape user input before using it inside a MongoDB $regex. */
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const httpUrl = z.url({ protocol: /^https?$/ }).max(500);

interface GitHubSettingsDoc {
  repo: string;
  branch: string;
  rootDir?: string | null;
  tokenHint?: string | null;
  check?: { ok?: boolean | null; items?: { name?: string | null; ok?: boolean | null; detail?: string | null }[]; checkedAt?: Date | null } | null;
}

function projectView(p: {
  _id: { toString(): string };
  name: string;
  apiKey: string;
  alertWebhookUrl?: string | null;
  github?: GitHubSettingsDoc | null;
  createdAt?: Date;
}) {
  return {
    id: p._id.toString(),
    name: p.name,
    apiKey: p.apiKey,
    alertWebhookUrl: p.alertWebhookUrl ?? null,
    // Built field by field: the encrypted token must never reach the browser
    github: p.github
      ? {
          repo: p.github.repo,
          branch: p.github.branch,
          rootDir: p.github.rootDir ?? "",
          tokenHint: p.github.tokenHint ?? null,
          check: p.github.check
            ? {
                ok: Boolean(p.github.check.ok),
                items: (p.github.check.items ?? []).map((i) => ({ name: i.name ?? "", ok: Boolean(i.ok), detail: i.detail ?? "" })),
                checkedAt: p.github.check.checkedAt ?? null,
              }
            : null,
        }
      : null,
    createdAt: p.createdAt,
  };
}

/**
 * Issues created before Phase 9a have no `services` / `environments` field,
 * and `.lean()` skips schema defaults, so fill in empty lists: the dashboard
 * can then always rely on arrays.
 */
function issueView<T extends { releases?: string[]; services?: string[]; environments?: string[] }>(issue: T) {
  return {
    ...issue,
    releases: issue.releases ?? [],
    services: issue.services ?? [],
    environments: issue.environments ?? [],
  };
}

// --- Projects --------------------------------------------------------------------

// GET /api/dashboard/projects -> my projects with their open-issue counts
dashboardRouter.get("/projects", async (req, res) => {
  const projects = await ProjectModel.find({ ownerId: req.userId! }, { name: 1, createdAt: 1 })
    .sort({ createdAt: -1 })
    .lean();

  const open = await IssueModel.aggregate<{ _id: { toString(): string }; count: number }>([
    { $match: { projectId: { $in: projects.map((p) => p._id) }, status: "unresolved" } },
    { $group: { _id: "$projectId", count: { $sum: 1 } } },
  ]);
  const openByProject = new Map(open.map((o) => [o._id.toString(), o.count]));

  res.json({
    projects: projects.map((p) => ({
      id: p._id.toString(),
      name: p.name,
      createdAt: p.createdAt,
      openIssues: openByProject.get(p._id.toString()) ?? 0,
    })),
  });
});

const CreateProjectSchema = z.object({ name: z.string().trim().min(1).max(100) });

// POST /api/dashboard/projects { name }
dashboardRouter.post("/projects", async (req, res) => {
  const parsed = CreateProjectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid project", issues: formatIssues(parsed.error) });
    return;
  }
  const project = await ProjectModel.create({
    name: parsed.data.name,
    ownerId: req.userId,
    apiKey: generateApiKey(),
  });
  res.status(201).json({ project: projectView(project) });
});

// Everything below is about ONE project the user must own.
const projectRouter = Router({ mergeParams: true });
dashboardRouter.use("/projects/:projectId", requireProjectOwner, projectRouter);

// GET /projects/:projectId
projectRouter.get("/", async (req, res) => {
  const project = await ProjectModel.findById(req.projectId).lean();
  res.json({ project: projectView(project!) });
});

const UpdateProjectSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  /** null removes the webhook (alerts are then skipped) */
  alertWebhookUrl: z.union([httpUrl, z.null()]).optional(),
});

// PATCH /projects/:projectId { name?, alertWebhookUrl? }
projectRouter.patch("/", async (req, res) => {
  const parsed = UpdateProjectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid project settings", issues: formatIssues(parsed.error) });
    return;
  }
  const { name, alertWebhookUrl } = parsed.data;

  const set: Record<string, string> = {};
  if (name !== undefined) set.name = name;
  if (alertWebhookUrl) set.alertWebhookUrl = alertWebhookUrl;

  const project = await ProjectModel.findByIdAndUpdate(
    req.projectId,
    {
      ...(Object.keys(set).length > 0 ? { $set: set } : {}),
      ...(alertWebhookUrl === null ? { $unset: { alertWebhookUrl: 1 } } : {}),
    },
    { returnDocument: "after" },
  ).lean();
  res.json({ project: projectView(project!) });
});

// POST /projects/:projectId/rotate-key -> new SDK key; the old one stops working
projectRouter.post("/rotate-key", async (req, res) => {
  const old = await ProjectModel.findById(req.projectId, { apiKey: 1 }).lean();
  const apiKey = generateApiKey();
  await ProjectModel.updateOne({ _id: req.projectId }, { $set: { apiKey } });
  if (old) forgetApiKey(old.apiKey);
  res.json({ apiKey });
});

// --- GitHub connection (AI fix agent, Phase 12) -----------------------------------

const GitHubSettingsSchema = z.object({
  /** "owner/name" or the repo's GitHub URL */
  repo: z.string().trim().min(3).max(200),
  branch: z.string().trim().min(1).max(200).default("main"),
  /** Folder of the app inside the repo; "" or "/" = the repo root */
  rootDir: z.string().trim().max(300).default(""),
  /** New token. Leave out to keep the stored one. */
  token: z.string().trim().max(400).optional(),
});

function secretsKeyOrFail(res: Response): string | null {
  if (config.SECRETS_KEY) return config.SECRETS_KEY;
  res.status(400).json({ error: "Set SECRETS_KEY in backend/.env first (see .env.example), then restart the API" });
  return null;
}

/** The stored token, decrypted; null if there is none or it can't be read (SECRETS_KEY changed). */
async function storedGitHubToken(projectId: string, key: string): Promise<string | null> {
  const project = await ProjectModel.findById(projectId).select("+github.tokenEncrypted").lean();
  const encrypted = project?.github?.tokenEncrypted;
  if (!encrypted) return null;
  try {
    return decryptSecret(encrypted, key);
  } catch {
    return null;
  }
}

// PUT /projects/:projectId/github { repo, branch, rootDir, token? } -> check the connection, then save it
projectRouter.put("/github", async (req, res) => {
  const key = secretsKeyOrFail(res);
  if (!key) return;
  const parsed = GitHubSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid GitHub settings", issues: formatIssues(parsed.error) });
    return;
  }

  const repo = parseRepo(parsed.data.repo);
  const rootDir = normalizeRootDir(parsed.data.rootDir);
  const { branch } = parsed.data;
  const issues = [
    ...(repo ? [] : [{ path: "repo", message: 'Use "owner/name" or the repository URL' }]),
    ...(isValidBranch(branch) ? [] : [{ path: "branch", message: "Not a valid branch name" }]),
    ...(rootDir === null ? [{ path: "rootDir", message: "Must be a folder inside the repository" }] : []),
  ];
  const newToken = parsed.data.token || undefined;
  if (newToken && !looksLikeGitHubToken(newToken)) {
    issues.push({ path: "token", message: "Doesn't look like a GitHub token (github_pat_… or ghp_…)" });
  }
  if (issues.length > 0 || !repo || rootDir === null) {
    res.status(400).json({ error: "Invalid GitHub settings", issues });
    return;
  }

  const token = newToken ?? (await storedGitHubToken(req.projectId!, key));
  if (!token) {
    res.status(400).json({ error: "Paste a GitHub token (none is stored, or the stored one can't be read because SECRETS_KEY changed)" });
    return;
  }

  const check = await checkConnection(token, repo, branch, rootDir);
  if (!check.items[0]?.ok) {
    // Can't even read the repo: don't save a connection that can't work
    res.status(400).json({ error: `Can't use this repository: ${check.items[0]?.detail ?? "unknown error"}`, check });
    return;
  }

  const project = await ProjectModel.findByIdAndUpdate(
    req.projectId,
    {
      $set: {
        github: { repo, branch, rootDir, tokenEncrypted: encryptSecret(token, key), tokenHint: token.slice(-4), check },
      },
    },
    { returnDocument: "after" },
  ).lean();
  res.json({ project: projectView(project!) });
});

// POST /projects/:projectId/github/check -> run the connection check again with the stored token
projectRouter.post("/github/check", async (req, res) => {
  const key = secretsKeyOrFail(res);
  if (!key) return;
  const project = await ProjectModel.findById(req.projectId).lean();
  if (!project?.github) {
    res.status(400).json({ error: "No GitHub repository connected" });
    return;
  }
  const token = await storedGitHubToken(req.projectId!, key);
  if (!token) {
    res.status(400).json({ error: "The stored token can't be read (SECRETS_KEY changed?): paste the token again" });
    return;
  }
  const { repo, branch, rootDir } = project.github;
  const check = await checkConnection(token, repo, branch, rootDir ?? "");
  const updated = await ProjectModel.findByIdAndUpdate(req.projectId, { $set: { "github.check": check } }, { returnDocument: "after" }).lean();
  res.json({ project: projectView(updated!) });
});

// DELETE /projects/:projectId/github -> disconnect (the token is deleted)
projectRouter.delete("/github", async (req, res) => {
  const project = await ProjectModel.findByIdAndUpdate(req.projectId, { $unset: { github: 1 } }, { returnDocument: "after" }).lean();
  res.json({ project: projectView(project!) });
});

// POST /projects/:projectId/alerts/test ("Send test alert" button)
projectRouter.post("/alerts/test", async (req, res) => {
  const result = await sendTestAlert(req.projectId!);
  if (result.ok) res.json({ ok: true });
  else res.status(400).json(result);
});

// --- Issues ------------------------------------------------------------------------

const IssueListQuery = z.object({
  status: z.enum(ISSUE_STATUSES).optional(),
  service: z.string().max(128).optional(),
  release: z.string().max(128).optional(),
  environment: z.string().max(64).optional(),
  /** Search in the title */
  q: z.string().trim().max(200).optional(),
  sort: z.enum(["lastSeen", "firstSeen", "eventCount"]).default("lastSeen"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});

const ISSUE_LIST_FIELDS = {
  title: 1,
  culprit: 1,
  status: 1,
  eventCount: 1,
  firstSeen: 1,
  lastSeen: 1,
  releases: 1,
  services: 1,
  environments: 1,
} as const;

// GET /projects/:projectId/issues?status=&service=&release=&environment=&q=&sort=&page=&limit=
projectRouter.get("/issues", async (req, res) => {
  const parsed = IssueListQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid filters", issues: formatIssues(parsed.error) });
    return;
  }
  const { status, service, release, environment, q, sort, page, limit } = parsed.data;
  const projectId = req.projectId!;

  const filter = {
    projectId,
    ...(status ? { status } : {}),
    ...(service ? { services: service } : {}),
    ...(release ? { releases: release } : {}),
    ...(environment ? { environments: environment } : {}),
    ...(q ? { title: { $regex: escapeRegex(q), $options: "i" } } : {}),
  };

  const [issues, total, services, releases, environments] = await Promise.all([
    IssueModel.find(filter, ISSUE_LIST_FIELDS)
      .sort({ [sort]: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    IssueModel.countDocuments(filter),
    // Values for the filter dropdowns
    IssueModel.distinct("services", { projectId }),
    IssueModel.distinct("releases", { projectId }),
    IssueModel.distinct("environments", { projectId }),
  ]);

  res.json({
    issues: issues.map(issueView),
    page,
    limit,
    total,
    filters: { services, releases, environments },
  });
});

// GET /projects/:projectId/issues/:issueId -> issue + latest event + alert history
projectRouter.get("/issues/:issueId", async (req, res) => {
  const { issueId } = req.params;
  if (!isObjectId(issueId)) {
    res.status(404).json({ error: "Issue not found" });
    return;
  }
  const issue = await IssueModel.findOne({ _id: issueId, projectId: req.projectId! }).lean();
  if (!issue) {
    res.status(404).json({ error: "Issue not found" });
    return;
  }
  const [latestEvent, alerts] = await Promise.all([
    EventModel.findOne({ issueId }).sort({ timestamp: -1 }).lean(),
    AlertModel.find({ issueId }, { reason: 1, status: 1, createdAt: 1, sentAt: 1, release: 1 })
      .sort({ createdAt: -1 })
      .limit(10)
      .lean(),
  ]);
  // aiConfig: lets the dashboard explain why there is no AI summary (keys not set)
  res.json({ issue: issueView(issue), latestEvent, alerts, aiConfig: { summaries: aiConfig.summaries, embeddings: aiConfig.embeddings } });
});

// POST /projects/:projectId/issues/:issueId/ai -> ("Regenerate") analyse the issue again
projectRouter.post("/issues/:issueId/ai", async (req, res) => {
  const issueId = req.params["issueId"] ?? "";
  if (!isObjectId(issueId) || !(await IssueModel.exists({ _id: issueId, projectId: req.projectId! }))) {
    res.status(404).json({ error: "Issue not found" });
    return;
  }
  if (!aiConfig.summaries) {
    res.status(400).json({ error: "AI summaries are off: set LLM_API_KEY and LLM_MODEL in backend/.env, then restart the API and worker" });
    return;
  }
  await markAiPending(issueId);
  await aiQueue.get().add("analyze", { issueId, reason: "regenerate" }, { jobId: aiJobId(issueId, "regenerate") });
  res.status(202).json({ ok: true });
});

const PageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

// GET /projects/:projectId/issues/:issueId/events?page=&limit= -> occurrences, newest first
projectRouter.get("/issues/:issueId/events", async (req, res) => {
  const { issueId } = req.params;
  const parsed = PageQuery.safeParse(req.query);
  if (!isObjectId(issueId) || !parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  const { page, limit } = parsed.data;
  const filter = { issueId, projectId: req.projectId! };
  const [events, total] = await Promise.all([
    EventModel.find(filter, {
      eventId: 1,
      timestamp: 1,
      message: 1,
      release: 1,
      environment: 1,
      service: 1,
      requestId: 1,
      user: 1,
    })
      .sort({ timestamp: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    EventModel.countDocuments(filter),
  ]);
  res.json({ events, page, limit, total });
});

const ResolveSchema = z.object({
  /** How it was fixed. Required: this is what the AI quotes for similar issues later. */
  note: z.string().trim().min(3, "Describe the fix in a few words").max(2000),
  /** Commit or pull request URL */
  link: httpUrl.optional(),
  /** Release that contains the fix (events from older releases won't reopen it) */
  fixedInRelease: z.string().trim().min(1).max(128).optional(),
});

// POST /projects/:projectId/issues/:issueId/resolve { note, link?, fixedInRelease? }
projectRouter.post("/issues/:issueId/resolve", async (req, res) => {
  const { issueId } = req.params;
  const parsed = ResolveSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "A fix note is required to resolve", issues: formatIssues(parsed.error) });
    return;
  }
  if (!isObjectId(issueId)) {
    res.status(404).json({ error: "Issue not found" });
    return;
  }
  const issue = await IssueModel.findOneAndUpdate(
    { _id: issueId, projectId: req.projectId! },
    { $set: { status: "resolved", resolution: { ...parsed.data, resolvedAt: new Date() } } },
    { returnDocument: "after" },
  ).lean();
  if (!issue) {
    res.status(404).json({ error: "Issue not found" });
    return;
  }
  res.json({ issue: issueView(issue) });
});

// POST /projects/:projectId/issues/:issueId/ignore  and  /reopen
for (const [action, status] of [
  ["ignore", "ignored"],
  ["reopen", "unresolved"],
] as const) {
  projectRouter.post(`/issues/:issueId/${action}`, async (req, res) => {
    const issueId = req.params["issueId"] ?? "";
    if (!isObjectId(issueId)) {
      res.status(404).json({ error: "Issue not found" });
      return;
    }
    const issue = await IssueModel.findOneAndUpdate(
      { _id: issueId, projectId: req.projectId! },
      { $set: { status } },
      { returnDocument: "after" },
    ).lean();
    if (!issue) {
      res.status(404).json({ error: "Issue not found" });
      return;
    }
    res.json({ issue: issueView(issue) });
  });
}

// --- Events --------------------------------------------------------------------------

// GET /projects/:projectId/events/:eventId -> one occurrence with stack, breadcrumbs, user, tags
projectRouter.get("/events/:eventId", async (req, res) => {
  const { eventId } = req.params;
  const event = isObjectId(eventId)
    ? await EventModel.findOne({ _id: eventId, projectId: req.projectId! }).lean()
    : null;
  if (!event) {
    res.status(404).json({ error: "Event not found" });
    return;
  }
  res.json({ event });
});

// GET /projects/:projectId/events/:eventId/context -> logs of this request across services
projectRouter.get("/events/:eventId/context", async (req, res) => {
  const context = await getEventContext(req.projectId!, req.params.eventId);
  if (!context) {
    res.status(404).json({ error: "Event not found" });
    return;
  }
  res.json(context);
});
