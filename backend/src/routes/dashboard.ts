import { Router, type Response } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { requireAuth, requireProjectOwner } from "../middleware/require-auth.js";
import { forgetProject } from "../middleware/api-key-auth.js";
import { openLiveStream } from "../live/hub.js";
import {
  AlertModel,
  CodeFileModel,
  EventModel,
  FixModel,
  ISSUE_STATUSES,
  IssueModel,
  ProjectModel,
  generateApiKey,
  generateBrowserKey,
  type CodeFileDoc,
  type Fix,
} from "../models/index.js";
import { formatIssues } from "../ingest/schemas.js";
import { getEventContext } from "../services/event-context.js";
import { deleteProjectAndData } from "../services/project-data.js";
import { sendTestAlert } from "../alerts/deliver.js";
import { markAiPending } from "../ai/analyze.js";
import { aiConfig, config } from "../config.js";
import { checkConnection, isValidBranch, normalizeRootDir, parseRepo } from "../github/connection.js";
import { readTicket, signTicket } from "../github/app-auth.js";
import { authorizeUrl, githubAppEnabled, installUrl, installationToken, userRepos, userTokenFromCode } from "../github/app.js";
import { repoToken } from "../github/repo-token.js";
import { agentJobId, aiJobId } from "../jobs.js";
import { agentQueue, aiQueue } from "../queues.js";
import { forgetKnowledge, loadCodeMap, markKnowledgeQueued } from "../agent/knowledge.js";
import { deleteBranch } from "../agent/git-write.js";

/**
 * Read/manage API for the dashboard. Every route needs a login session
 * (access token, src/auth), and every /projects/:projectId route checks that the logged-in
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
  installationId?: number | null;
  check?: { ok?: boolean | null; items?: { name?: string | null; ok?: boolean | null; detail?: string | null }[]; checkedAt?: Date | null } | null;
}

interface CodeIndexDoc {
  status?: string | null;
  progress?: string | null;
  commit?: string | null;
  branch?: string | null;
  requestedAt?: Date | null;
  builtAt?: Date | null;
  files?: number | null;
  testFiles?: number | null;
  symbols?: number | null;
  summaries?: number | null;
  chunks?: number | null;
  skippedFiles?: number | null;
  fetched?: number | null;
  summarised?: number | null;
  embedded?: number | null;
  rules?: string | null;
  warnings?: string[] | null;
  error?: string | null;
}

/** The fix agent's knowledge of the repo (Phase 12b): state and counts for the Settings page */
function codeIndexView(c: CodeIndexDoc | null | undefined) {
  if (!c?.status) return null;
  return {
    status: c.status,
    progress: c.progress ?? null,
    commit: c.commit ?? null,
    branch: c.branch ?? null,
    requestedAt: c.requestedAt ?? null,
    builtAt: c.builtAt ?? null,
    files: c.files ?? 0,
    testFiles: c.testFiles ?? 0,
    symbols: c.symbols ?? 0,
    summaries: c.summaries ?? 0,
    chunks: c.chunks ?? 0,
    skippedFiles: c.skippedFiles ?? 0,
    lastBuild: { fetched: c.fetched ?? 0, summarised: c.summarised ?? 0, embedded: c.embedded ?? 0 },
    rulesFound: Boolean(c.rules),
    warnings: c.warnings ?? [],
    error: c.error ?? null,
  };
}

function projectView(p: {
  _id: { toString(): string };
  name: string;
  apiKey: string;
  browserKey?: string | null;
  allowedOrigins?: string[] | null;
  alertWebhookUrl?: string | null;
  github?: GitHubSettingsDoc | null;
  codeIndex?: CodeIndexDoc | null;
  createdAt?: Date;
}) {
  return {
    id: p._id.toString(),
    name: p.name,
    /** The server key (secret, Node.js) */
    apiKey: p.apiKey,
    /** The browser key (public, web pages); "" only until the API's start-up gives old projects one */
    browserKey: p.browserKey ?? "",
    allowedOrigins: p.allowedOrigins ?? [],
    alertWebhookUrl: p.alertWebhookUrl ?? null,
    // Built field by field
    github: p.github
      ? {
          repo: p.github.repo,
          branch: p.github.branch,
          rootDir: p.github.rootDir ?? "",
          /** false = connected before "Connect with GitHub" existed (pasted token, no longer used): connect again */
          viaApp: Boolean(p.github.installationId),
          check: p.github.check
            ? {
                ok: Boolean(p.github.check.ok),
                items: (p.github.check.items ?? []).map((i) => ({ name: i.name ?? "", ok: Boolean(i.ok), detail: i.detail ?? "" })),
                checkedAt: p.github.check.checkedAt ?? null,
              }
            : null,
        }
      : null,
    codeIndex: p.github ? codeIndexView(p.codeIndex) : null,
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

// GET /projects/:projectId/live -> Server-Sent Events: "update" messages when issues
// change (new issue, new event, AI done, fix step), sent by the worker through Redis
projectRouter.get("/live", openLiveStream);

const EventStatsQuery = z.object({
  days: z.coerce.number().int().min(1).max(90).default(14),
  issueId: z.string().regex(/^[0-9a-f]{24}$/i).optional(),
});

// GET /projects/:projectId/stats/events?days=14&issueId= -> errors per day (UTC), oldest first,
// days without errors included as 0. Read-only; for the dashboard's "errors over time" charts.
projectRouter.get("/stats/events", async (req, res) => {
  const parsed = EventStatsQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid query", issues: formatIssues(parsed.error) });
    return;
  }
  const { days, issueId } = parsed.data;
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const since = new Date(today.getTime() - (days - 1) * 24 * 3600_000);

  const rows = await EventModel.aggregate<{ _id: string; n: number }>([
    {
      $match: {
        projectId: new Types.ObjectId(req.projectId!),
        ...(issueId ? { issueId: new Types.ObjectId(issueId) } : {}),
        timestamp: { $gte: since },
      },
    },
    { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$timestamp" } }, n: { $sum: 1 } } },
  ]);
  const counts = new Map(rows.map((r) => [r._id, r.n]));
  const series = Array.from({ length: days }, (_, i) => {
    const day = new Date(since.getTime() + i * 24 * 3600_000).toISOString().slice(0, 10);
    return { day, events: counts.get(day) ?? 0 };
  });
  res.json({ days: series, total: series.reduce((sum, d) => sum + d.events, 0) });
});

// GET /projects/:projectId
projectRouter.get("/", async (req, res) => {
  const project = await ProjectModel.findById(req.projectId).lean();
  res.json({ project: projectView(project!) });
});

/** A website, stored as its origin: "https://MyShop.com/cart" -> "https://myshop.com" */
const OriginSchema = z
  .string()
  .trim()
  .max(300)
  .transform((value, ctx) => {
    try {
      const url = new URL(value);
      if (url.protocol === "http:" || url.protocol === "https:") return url.origin;
    } catch {
      // reported below
    }
    ctx.addIssue({ code: "custom", message: `Not a website address (https://…): ${value}` });
    return z.NEVER;
  });

const UpdateProjectSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  /** null removes the webhook (alerts are then skipped) */
  alertWebhookUrl: z.union([httpUrl, z.null()]).optional(),
  /** Websites allowed to use the browser key; [] = any site */
  allowedOrigins: z.array(OriginSchema).max(20).optional(),
});

// PATCH /projects/:projectId { name?, alertWebhookUrl?, allowedOrigins? }
projectRouter.patch("/", async (req, res) => {
  const parsed = UpdateProjectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid project settings", issues: formatIssues(parsed.error) });
    return;
  }
  const { name, alertWebhookUrl, allowedOrigins } = parsed.data;

  const set: Record<string, string | string[]> = {};
  if (name !== undefined) set.name = name;
  if (alertWebhookUrl) set.alertWebhookUrl = alertWebhookUrl;
  if (allowedOrigins) set.allowedOrigins = [...new Set(allowedOrigins)];

  const project = await ProjectModel.findByIdAndUpdate(
    req.projectId,
    {
      ...(Object.keys(set).length > 0 ? { $set: set } : {}),
      ...(alertWebhookUrl === null ? { $unset: { alertWebhookUrl: 1 } } : {}),
    },
    { returnDocument: "after" },
  ).lean();
  // The key cache holds the allowed origins: apply the new list now
  if (allowedOrigins) forgetProject(req.projectId!);
  res.json({ project: projectView(project!) });
});

const DeleteProjectSchema = z.object({ confirm: z.string() });

// DELETE /projects/:projectId { confirm: <the project's name> } -> the project and all its
// data are deleted; its keys stop working at once. (Branches and pull requests the fix agent
// made stay on GitHub, and so does the Tracewise app's installation: removed there.)
projectRouter.delete("/", async (req, res) => {
  const parsed = DeleteProjectSchema.safeParse(req.body ?? {});
  const project = await ProjectModel.findById(req.projectId, { name: 1 }).lean();
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  if (!parsed.success || parsed.data.confirm.trim() !== project.name) {
    res.status(400).json({ error: "Type the project's name to confirm" });
    return;
  }
  await deleteProjectAndData(project);
  res.json({ ok: true });
});

const RotateKeySchema = z.object({ key: z.enum(["server", "browser"]).default("server") });

// POST /projects/:projectId/rotate-key { key?: "server" | "browser" } -> a new key of that kind;
// the old one stops working at once, the other key is not touched
projectRouter.post("/rotate-key", async (req, res) => {
  const parsed = RotateKeySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "key must be \"server\" or \"browser\"" });
    return;
  }
  if (parsed.data.key === "browser") {
    const browserKey = generateBrowserKey();
    await ProjectModel.updateOne({ _id: req.projectId }, { $set: { browserKey } });
    forgetProject(req.projectId!);
    res.json({ browserKey });
    return;
  }
  const apiKey = generateApiKey();
  await ProjectModel.updateOne({ _id: req.projectId }, { $set: { apiKey } });
  forgetProject(req.projectId!);
  res.json({ apiKey });
});

// --- GitHub connection (AI fix agent, Phase 12) -----------------------------------

const GitHubSettingsSchema = z.object({
  branch: z.string().trim().min(1).max(200),
  /** Folder of the app inside the repo; "" or "/" = the repo root */
  rootDir: z.string().trim().max(300).default(""),
});

type StoredGitHub = GitHubSettingsDoc;

async function storedGitHub(projectId: string): Promise<StoredGitHub | null> {
  return (await ProjectModel.findById(projectId).lean())?.github ?? null;
}

/** A 1-hour token for the connected repo, or the reason there is none */
async function currentToken(gh: StoredGitHub | null): Promise<{ token: string } | { error: string }> {
  if (!gh) return { error: "No GitHub repository connected" };
  try {
    return { token: await repoToken(gh) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** Save a checked connection; a new repo or folder forgets the old knowledge; a ready one builds it */
async function saveConnection(res: Response, projectId: string, github: { repo: string; branch: string; rootDir: string; installationId: number; check: { ok: boolean } }) {
  const previous = (await ProjectModel.findById(projectId).lean())?.github;
  if (previous && (previous.repo !== github.repo || (previous.rootDir ?? "") !== github.rootDir)) await forgetKnowledge(projectId);

  const project = await ProjectModel.findByIdAndUpdate(projectId, { $set: { github } }, { returnDocument: "after" }).lean();

  // Connected and ready: build (or refresh) the agent's knowledge of the code in the background.
  // Unchanged files are cached, so saving again costs almost nothing.
  if (github.check.ok && (await queueKnowledgeBuild(projectId))) {
    res.json({ project: projectView((await ProjectModel.findById(projectId).lean())!) });
    return;
  }
  res.json({ project: projectView(project!) });
}

/** 400 with the problems, or the cleaned-up repo, branch and folder */
function checkSettings(res: Response, input: { repo: string; branch: string; rootDir: string }): { repo: string; branch: string; rootDir: string } | null {
  const repo = parseRepo(input.repo);
  const rootDir = normalizeRootDir(input.rootDir);
  const issues = [
    ...(repo ? [] : [{ path: "repo", message: 'Use "owner/name"' }]),
    ...(isValidBranch(input.branch) ? [] : [{ path: "branch", message: "Not a valid branch name" }]),
    ...(rootDir === null ? [{ path: "rootDir", message: "Must be a folder inside the repository" }] : []),
  ];
  if (issues.length > 0 || !repo || rootDir === null) {
    res.status(400).json({ error: "Invalid GitHub settings", issues });
    return null;
  }
  return { repo, branch: input.branch, rootDir };
}

// PUT /projects/:projectId/github { branch, rootDir } -> change the connected repo's branch or app folder, check, save.
// (Another repository: Connect with GitHub again.)
projectRouter.put("/github", async (req, res) => {
  const parsed = GitHubSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid GitHub settings", issues: formatIssues(parsed.error) });
    return;
  }
  const stored = await storedGitHub(req.projectId!);
  const current = await currentToken(stored);
  if ("error" in current) {
    res.status(400).json({ error: current.error });
    return;
  }
  const settings = checkSettings(res, { repo: stored!.repo, ...parsed.data });
  if (!settings) return;

  const check = await checkConnection(current.token, settings.repo, settings.branch, settings.rootDir);
  if (!check.items[0]?.ok) {
    // Can't even read the repo: don't save a connection that can't work
    res.status(400).json({ error: `Can't use this repository: ${check.items[0]?.detail ?? "unknown error"}`, check });
    return;
  }
  await saveConnection(res, req.projectId!, { ...settings, installationId: stored!.installationId!, check });
});

// --- "Connect with GitHub" (the Tracewise GitHub App; flow explained in github/app-auth.ts) ---

const ticketSecret = new TextEncoder().encode(config.JWT_SECRET);

// GET /projects/:projectId/github/app -> is "Connect with GitHub" set up? + the GitHub sign-in link for this project
projectRouter.get("/github/app", async (req, res) => {
  if (!githubAppEnabled) {
    res.json({ enabled: false });
    return;
  }
  const state = await signTicket(ticketSecret, { purpose: "github-authorize", projectId: req.projectId!, userId: req.userId!, choices: [] });
  res.json({ enabled: true, authorizeUrl: authorizeUrl(state), installUrl: installUrl() });
});

const AppReposSchema = z.object({ code: z.string().trim().min(1).max(200), state: z.string().trim().min(1).max(4000) });

// POST /projects/:projectId/github/app/repos { code, state } -> the repos this GitHub user installed the app on
projectRouter.post("/github/app/repos", async (req, res) => {
  if (!githubAppEnabled) {
    res.status(400).json({ error: "Connect with GitHub is not set up on this server (GITHUB_APP_* in backend/.env)" });
    return;
  }
  const parsed = AppReposSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid sign-in answer from GitHub", issues: formatIssues(parsed.error) });
    return;
  }
  const expected = { purpose: "github-authorize" as const, projectId: req.projectId!, userId: req.userId! };
  if (!(await readTicket(ticketSecret, parsed.data.state, expected))) {
    res.status(400).json({ error: "This GitHub sign-in expired or was started elsewhere: click Connect with GitHub again" });
    return;
  }

  let repos: Awaited<ReturnType<typeof userRepos>>;
  try {
    repos = await userRepos(await userTokenFromCode(parsed.data.code));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }
  // The repos go back inside a signed ticket: connecting is only allowed for one of them
  const ticket = await signTicket(ticketSecret, {
    purpose: "github-connect",
    projectId: req.projectId!,
    userId: req.userId!,
    choices: repos.map((r) => ({ installationId: r.installationId, repo: r.repo })),
  });
  res.json({
    repos: repos.map((r) => ({ repo: r.repo, account: r.account, defaultBranch: r.defaultBranch, private: r.private })),
    ticket,
    installUrl: installUrl(),
  });
});

const AppConnectSchema = z.object({
  ticket: z.string().trim().min(1).max(20_000),
  repo: z.string().trim().min(3).max(200),
  branch: z.string().trim().min(1).max(200),
  rootDir: z.string().trim().max(300).default(""),
});

// POST /projects/:projectId/github/app/connect { ticket, repo, branch, rootDir } -> check the connection, then save it
projectRouter.post("/github/app/connect", async (req, res) => {
  const parsed = AppConnectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid GitHub settings", issues: formatIssues(parsed.error) });
    return;
  }
  const ticket = await readTicket(ticketSecret, parsed.data.ticket, { purpose: "github-connect", projectId: req.projectId!, userId: req.userId! });
  if (!ticket) {
    res.status(400).json({ error: "This GitHub sign-in expired: click Connect with GitHub again" });
    return;
  }
  const choice = ticket.choices.find((c) => c.repo === parsed.data.repo);
  if (!choice) {
    res.status(400).json({ error: "Pick one of the repositories listed (the ones Tracewise is installed on)" });
    return;
  }
  const settings = checkSettings(res, parsed.data);
  if (!settings) return;

  let token: string;
  try {
    token = await installationToken(choice.installationId);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }
  const check = await checkConnection(token, settings.repo, settings.branch, settings.rootDir);
  if (!check.items[0]?.ok) {
    res.status(400).json({ error: `Can't use this repository: ${check.items[0]?.detail ?? "unknown error"}`, check });
    return;
  }
  await saveConnection(res, req.projectId!, { ...settings, installationId: choice.installationId, check });
});

/** Queue a knowledge build; false if Redis is down (the Settings page then offers "Build") */
async function queueKnowledgeBuild(projectId: string): Promise<boolean> {
  try {
    await agentQueue.get().add("index", { projectId, task: "index" }, { jobId: agentJobId(projectId, "index") });
  } catch (err) {
    console.error(`Could not queue the code knowledge build: ${err instanceof Error ? err.message : err}`);
    return false;
  }
  await markKnowledgeQueued(projectId);
  return true;
}

// POST /projects/:projectId/github/knowledge -> rebuild the agent's knowledge of the repo
projectRouter.post("/github/knowledge", async (req, res) => {
  const project = await ProjectModel.findById(req.projectId).lean();
  if (!project?.github) {
    res.status(400).json({ error: "No GitHub repository connected" });
    return;
  }
  const state = project.codeIndex;
  const busySince = state?.status === "building" ? state.startedAt : state?.status === "queued" ? state.requestedAt : null;
  // A build that started over 15 minutes ago is assumed dead (worker stopped): allow a new one
  if (busySince && Date.now() - new Date(busySince).getTime() < 15 * 60_000) {
    res.status(409).json({ error: "A build is already running" });
    return;
  }
  if (!(await queueKnowledgeBuild(req.projectId!))) {
    res.status(503).json({ error: "Can't reach Redis: is it running in WSL? Then try again." });
    return;
  }
  res.status(202).json({ project: projectView((await ProjectModel.findById(req.projectId).lean())!) });
});

// GET /projects/:projectId/github/knowledge -> what the agent knows, file by file
projectRouter.get("/github/knowledge", async (req, res) => {
  const files = await CodeFileModel.find({ projectId: req.projectId }).sort({ path: 1 }).lean<CodeFileDoc[]>();
  const map = await loadCodeMap(req.projectId!);
  res.json({
    files: files.map((f) => ({
      path: f.path,
      isTest: Boolean(f.isTest),
      lines: f.lines ?? 0,
      summary: f.summary ?? null,
      /** The summary was written for an older version of the file */
      summaryOutdated: Boolean(f.summary) && f.summaryBlobSha !== f.blobSha,
      parseError: f.parseError ?? null,
      symbols: f.symbols.map((s) => ({
        name: s.name,
        kind: s.kind,
        line: s.line,
        endLine: s.endLine,
        exported: s.exported,
        usedBy: map.callersOf({ path: f.path, name: s.name }).map((u) => ({ path: u.path, from: u.from, line: u.line, kind: u.kind })),
      })),
      importedBy: map.importersOf(f.path),
      testedBy: map.testsFor(f.path),
    })),
  });
});

// POST /projects/:projectId/github/check -> run the connection check again
projectRouter.post("/github/check", async (req, res) => {
  const stored = await storedGitHub(req.projectId!);
  const current = await currentToken(stored);
  if ("error" in current) {
    res.status(400).json({ error: current.error });
    return;
  }
  const { repo, branch, rootDir } = stored!;
  const check = await checkConnection(current.token, repo, branch, rootDir ?? "");
  const updated = await ProjectModel.findByIdAndUpdate(req.projectId, { $set: { "github.check": check } }, { returnDocument: "after" }).lean();
  res.json({ project: projectView(updated!) });
});

// DELETE /projects/:projectId/github -> disconnect (the Tracewise app stays installed on GitHub until the owner removes it there)
projectRouter.delete("/github", async (req, res) => {
  await forgetKnowledge(req.projectId!);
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

// --- Fix agent: preview (Phase 12c) ---------------------------------------------------
// Nothing here writes to GitHub: the agent prepares a fix in memory and the
// dashboard shows it. Apply (12d) is a separate, explicit step.

/** A fix that has been "preparing" this long is assumed dead (worker stopped) */
const FIX_STALE_MS = 15 * 60_000;

type FixDoc = Fix & { _id: { toString(): string }; createdAt?: Date };

function fixView(f: FixDoc) {
  return {
    id: f._id.toString(),
    status: f.status,
    progress: f.progress ?? null,
    attempt: f.attempt ?? 1,
    hint: f.hint ?? null,
    requestedAt: f.requestedAt ?? f.createdAt ?? null,
    preparedAt: f.preparedAt ?? null,
    model: f.model ?? null,
    branch: f.branch ?? null,
    commit: f.commit ?? null,
    release: f.release ?? null,
    crash: f.crash?.path ? { path: f.crash.path, line: f.crash.line ?? 0, symbol: f.crash.symbol ?? null } : null,
    plan: f.plan ?? null,
    why: f.why ?? [],
    risks: f.risks ?? [],
    // The diff only: the whole file texts stay on the server
    files: (f.files ?? []).map((file) => ({
      path: file.path,
      isTest: Boolean(file.isTest),
      created: Boolean(file.created),
      added: file.added ?? 0,
      removed: file.removed ?? 0,
      hunks: file.hunks ?? [],
    })),
    safety: f.safety ?? [],
    impact: f.impact ?? [],
    warnings: f.warnings ?? [],
    rejected: f.rejected ?? [],
    failures: f.failures ?? [],
    // Apply (12d)
    appliedAt: f.appliedAt ?? null,
    fixBranch: f.fixBranch ?? null,
    baseCommit: f.baseCommit ?? null,
    testAttempt: f.testAttempt ?? null,
    runs: (f.runs ?? []).map((r) => ({
      attempt: r.attempt ?? 1,
      commit: r.commit ?? null,
      startedAt: r.startedAt ?? null,
      finishedAt: r.finishedAt ?? null,
      status: r.status ?? "waiting",
      runUrl: r.runUrl ?? null,
      failedStep: r.failedStep ?? null,
      output: r.output ?? null,
      changes: r.changes ?? [],
    })),
    prNumber: f.prNumber ?? null,
    prUrl: f.prUrl ?? null,
    // After the PR (12d-2)
    mergeCommit: f.mergeCommit ?? null,
    mergedAt: f.mergedAt ?? null,
    closedAt: f.closedAt ?? null,
    releaseChecks: (f.releaseChecks ?? []).map((c) => ({
      release: c.release ?? "",
      contains: c.contains ?? null,
      firstSeen: c.firstSeen ?? null,
    })),
    productionRelease: f.productionRelease ?? null,
    productionSeenAt: f.productionSeenAt ?? null,
    confirmBy: f.confirmBy ?? null,
    confirmedAt: f.confirmedAt ?? null,
    regressedRelease: f.regressedRelease ?? null,
    regressedAt: f.regressedAt ?? null,
    trackedAt: f.trackedAt ?? null,
  };
}

async function issueInProject(issueId: string, projectId: string) {
  return isObjectId(issueId) && Boolean(await IssueModel.exists({ _id: issueId, projectId }));
}

// GET /projects/:projectId/issues/:issueId/fix -> latest fix attempt, earlier ones, and whether the agent can run
projectRouter.get("/issues/:issueId/fix", async (req, res) => {
  const issueId = req.params["issueId"] ?? "";
  if (!(await issueInProject(issueId, req.projectId!))) {
    res.status(404).json({ error: "Issue not found" });
    return;
  }
  const [fixes, project] = await Promise.all([
    FixModel.find({ issueId }).sort({ createdAt: -1 }).limit(6).lean<FixDoc[]>(),
    ProjectModel.findById(req.projectId).lean(),
  ]);
  const [latest, ...earlier] = fixes;
  res.json({
    fix: latest ? fixView(latest) : null,
    earlier: earlier.map((f) => ({
      id: f._id.toString(),
      attempt: f.attempt ?? 1,
      status: f.status,
      requestedAt: f.requestedAt ?? f.createdAt ?? null,
      hint: f.hint ?? null,
      approach: (f.plan as { approach?: string } | undefined)?.approach ?? null,
      failure: f.failures?.[0] ?? null,
    })),
    agent: {
      ai: aiConfig.summaries,
      model: aiConfig.summaries ? aiConfig.agentModel : null,
      github: project?.github ? project.github.repo : null,
      ready: project?.github?.check?.ok === true,
      knowledge: project?.codeIndex?.status ?? null,
      /** Minutes a release with a merged fix must run without the crash (FIX_CONFIRM_MINUTES) */
      confirmMinutes: config.FIX_CONFIRM_MINUTES,
    },
  });
});

const FixRequestSchema = z.object({
  hint: z.string().trim().max(1000).optional(),
  /** "Try another way": a different approach than the open preview */
  another: z.boolean().optional(),
});

// POST /projects/:projectId/issues/:issueId/fix { hint? } -> "Fix the error" / "Try another way"
projectRouter.post("/issues/:issueId/fix", async (req, res) => {
  const issueId = req.params["issueId"] ?? "";
  const body = FixRequestSchema.safeParse(req.body ?? {});
  if (!body.success) {
    res.status(400).json({ error: "The note can be at most 1000 characters" });
    return;
  }
  if (!(await issueInProject(issueId, req.projectId!))) {
    res.status(404).json({ error: "Issue not found" });
    return;
  }
  if (!aiConfig.summaries) {
    res.status(400).json({ error: "AI is off: set LLM_API_KEY and LLM_MODEL in backend/.env, then restart the API and worker" });
    return;
  }
  const project = await ProjectModel.findById(req.projectId).lean();
  if (!project?.github) {
    res.status(400).json({ error: "Connect a GitHub repository first (Settings)" });
    return;
  }
  if (project.github.check?.ok !== true) {
    res.status(400).json({ error: "The GitHub connection check isn't passing: open Settings and run it again" });
    return;
  }
  const busy = await FixModel.findOne({ issueId, status: "preparing" }).sort({ createdAt: -1 }).lean();
  if (busy && Date.now() - new Date(busy.requestedAt ?? 0).getTime() < FIX_STALE_MS) {
    res.status(409).json({ error: "The agent is already preparing a fix for this issue" });
    return;
  }
  if (await FixModel.exists({ issueId, status: { $in: ["applying", "testing"] } })) {
    res.status(409).json({ error: "The agent is applying a fix for this issue: wait for the result or cancel it" });
    return;
  }

  const instead = body.data.another ? await FixModel.findOne({ issueId, status: "ready" }).sort({ createdAt: -1 }).select({ _id: 1 }).lean() : null;
  // The new attempt replaces the open one (a stale "preparing" one too)
  await FixModel.updateMany({ issueId, status: { $in: ["preparing", "ready"] } }, { $set: { status: "replaced" }, $unset: { progress: 1 } });
  const attempt = (await FixModel.countDocuments({ issueId })) + 1;
  const hint = body.data.hint || undefined;
  const fix = await FixModel.create({
    projectId: req.projectId,
    issueId,
    status: "preparing",
    progress: "Waiting for the worker",
    attempt,
    hint,
    instead: instead?._id,
  });
  const fixId = fix._id.toString();
  try {
    await agentQueue.get().add("preview", { projectId: req.projectId!, task: "preview", fixId }, { jobId: agentJobId(req.projectId!, "preview") });
  } catch (err) {
    console.error(`Could not queue the fix: ${err instanceof Error ? err.message : err}`);
    await FixModel.deleteOne({ _id: fix._id });
    res.status(503).json({ error: "Can't reach Redis: is it running in WSL? Then try again." });
    return;
  }
  res.status(202).json({ fix: fixView(fix.toObject() as unknown as FixDoc) });
});

const ApplySchema = z.object({ fixId: z.string().regex(/^[0-9a-f]{24}$/i) });

// POST /projects/:projectId/issues/:issueId/fix/apply { fixId } -> "Apply fix": branch + commit + GitHub Actions + pull request.
// The first step that writes to GitHub; the user approved exactly the preview `fixId`.
projectRouter.post("/issues/:issueId/fix/apply", async (req, res) => {
  const issueId = req.params["issueId"] ?? "";
  const body = ApplySchema.safeParse(req.body ?? {});
  if (!body.success || !(await issueInProject(issueId, req.projectId!))) {
    res.status(404).json({ error: "Fix not found" });
    return;
  }
  if (!aiConfig.summaries) {
    res.status(400).json({ error: "AI is off: set LLM_API_KEY and LLM_MODEL in backend/.env, then restart the API and worker" });
    return;
  }
  const project = await ProjectModel.findById(req.projectId).lean();
  if (project?.github?.check?.ok !== true) {
    res.status(400).json({ error: "The GitHub connection check isn't passing: open Settings and run it again" });
    return;
  }
  const latest = await FixModel.findOne({ issueId }).sort({ createdAt: -1 }).select({ _id: 1 }).lean();
  const fix = await FixModel.findOneAndUpdate(
    { _id: body.data.fixId, issueId, status: "ready" },
    { $set: { status: "applying", appliedAt: new Date(), progress: "Waiting for the worker" } },
    { returnDocument: "after" },
  ).lean<FixDoc>();
  if (!fix || latest?._id.toString() !== body.data.fixId) {
    if (fix) await FixModel.updateOne({ _id: fix._id }, { $set: { status: "ready" }, $unset: { progress: 1, appliedAt: 1 } });
    res.status(409).json({ error: "This preview is no longer open: reload the page" });
    return;
  }
  try {
    await agentQueue.get().add("apply", { projectId: req.projectId!, task: "apply", fixId: body.data.fixId }, { jobId: agentJobId(req.projectId!, "apply") });
  } catch (err) {
    console.error(`Could not queue the apply: ${err instanceof Error ? err.message : err}`);
    await FixModel.updateOne({ _id: fix._id, status: "applying" }, { $set: { status: "ready" }, $unset: { progress: 1, appliedAt: 1 } });
    res.status(503).json({ error: "Can't reach Redis: is it running in WSL? Then try again." });
    return;
  }
  res.status(202).json({ fix: fixView(fix) });
});

// POST /projects/:projectId/issues/:issueId/fix/cancel -> stop or dismiss the open fix
projectRouter.post("/issues/:issueId/fix/cancel", async (req, res) => {
  const issueId = req.params["issueId"] ?? "";
  if (!(await issueInProject(issueId, req.projectId!))) {
    res.status(404).json({ error: "Issue not found" });
    return;
  }
  const fix = await FixModel.findOneAndUpdate(
    { issueId, status: { $in: ["preparing", "ready", "applying", "testing"] } },
    { $set: { status: "cancelled" }, $unset: { progress: 1 } },
    { sort: { createdAt: -1 }, returnDocument: "after" },
  ).lean<FixDoc>();
  if (!fix) {
    res.status(409).json({ error: "No fix is open for this issue" });
    return;
  }
  // Cancelled while testing: delete the agent's branch (no pull request was opened yet).
  // If this fails, the worker deletes it when it next looks at the fix.
  if (fix.fixBranch) {
    const stored = await storedGitHub(req.projectId!);
    const current = await currentToken(stored);
    if (stored && "token" in current) {
      await deleteBranch(current.token, stored.repo, fix.fixBranch).catch((err: unknown) => {
        console.error(`Could not delete ${fix.fixBranch}: ${err instanceof Error ? err.message : err}`);
      });
    }
  }
  res.json({ fix: fixView(fix) });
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
