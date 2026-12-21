import { Types } from "mongoose";
import { aiConfig, config } from "../config.js";
import { AlertModel, FixModel, IssueModel, ProjectModel, type AlertReason } from "../models/index.js";
import { buildWebhookBody, type AlertMessage } from "./format.js";

const WEBHOOK_TIMEOUT_MS = 10_000;

/** POST the message. Throws on network errors and non-2xx answers (so the job retries). */
export async function postWebhook(webhookUrl: string, message: AlertMessage): Promise<void> {
  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(buildWebhookBody(webhookUrl, message)),
    signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 200);
    throw new Error(`Webhook answered ${res.status}${text ? `: ${text}` : ""}`);
  }
}

export function issueUrl(projectId: string, issueId: string) {
  return `${config.DASHBOARD_URL.replace(/\/$/, "")}/projects/${projectId}/issues/${issueId}`;
}

/** The fix agent's card on the issue page (the dashboard scrolls to #fix). Nothing starts until the user clicks there. */
export function fixUrl(projectId: string, issueId: string) {
  return `${issueUrl(projectId, issueId)}#fix`;
}

export type DeliveryResult = "sent" | "skipped" | "already_done";

/**
 * Send one alert from the outbox.
 *
 * Safe to run more than once: an alert that is no longer "pending" is left
 * alone. A failed POST throws, so BullMQ retries with backoff; after the last
 * attempt the worker marks the alert "failed".
 *
 * (Delivery is at-least-once: if the POST succeeds but saving "sent" fails, a
 * retry can post it again. Webhooks like Discord's have no way to prevent that.)
 */
export async function deliverAlert(alertId: string): Promise<DeliveryResult> {
  const alert = await AlertModel.findById(alertId);
  if (!alert || alert.status !== "pending") return "already_done";

  const [issue, project] = await Promise.all([
    IssueModel.findById(alert.issueId).lean(),
    ProjectModel.findById(alert.projectId).lean(),
  ]);

  if (!issue || !project?.alertWebhookUrl) {
    alert.status = "skipped";
    alert.lastError = issue ? "No alert webhook set for this project" : "Issue no longer exists";
    await alert.save();
    return "skipped";
  }

  const resolution = issue.resolution as { note?: string } | null | undefined;
  const reason = alert.reason as AlertReason;
  let previousFix = reason === "regression" ? resolution?.note : undefined;
  if (reason === "fix_failed") {
    const fix = await FixModel.findOne({ issueId: issue._id, prNumber: { $exists: true } }, { prNumber: 1, prUrl: 1 })
      .sort({ mergedAt: -1, createdAt: -1 })
      .lean();
    if (fix?.prNumber) previousFix = `Pull request #${fix.prNumber}${fix.prUrl ? ` (${fix.prUrl})` : ""}`;
  }
  // "Fix the error" link: only when the fix agent can actually run for this project
  const agentReady = aiConfig.summaries && project.github?.check?.ok === true;
  const message: AlertMessage = {
    reason,
    projectId: project._id.toString(),
    projectName: project.name,
    issueId: issue._id.toString(),
    title: issue.title,
    culprit: issue.culprit,
    eventCount: issue.eventCount,
    firstSeen: issue.firstSeen,
    release: alert.release,
    service: alert.service,
    environment: alert.environment,
    previousFix,
    url: issueUrl(project._id.toString(), issue._id.toString()),
    ...(agentReady ? { fixUrl: fixUrl(project._id.toString(), issue._id.toString()) } : {}),
  };

  alert.attempts += 1;
  try {
    await postWebhook(project.alertWebhookUrl, message);
  } catch (err) {
    alert.lastError = err instanceof Error ? err.message : String(err);
    await alert.save();
    throw err;
  }

  alert.status = "sent";
  alert.sentAt = new Date();
  alert.lastError = undefined;
  await alert.save();
  return "sent";
}

/** "Send test alert" button (and the set:webhook script). Sends right away, no queue. */
export async function sendTestAlert(projectId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!Types.ObjectId.isValid(projectId)) return { ok: false, error: "Project not found" };
  const project = await ProjectModel.findById(projectId).lean();
  if (!project) return { ok: false, error: "Project not found" };
  if (!project.alertWebhookUrl) return { ok: false, error: "No alert webhook set for this project" };

  try {
    await postWebhook(project.alertWebhookUrl, {
      reason: "test",
      projectId: project._id.toString(),
      projectName: project.name,
      title: "Alerts are working. You will get one message per new issue, and one if a resolved issue comes back.",
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
