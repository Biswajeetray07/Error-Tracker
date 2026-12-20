import { Router } from "express";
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
import { aiConfig } from "../config.js";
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

function projectView(p: {
  _id: { toString(): string };
  name: string;
  apiKey: string;
  alertWebhookUrl?: string | null;
  createdAt?: Date;
}) {
  return {
    id: p._id.toString(),
    name: p.name,
    apiKey: p.apiKey,
    alertWebhookUrl: p.alertWebhookUrl ?? null,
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
