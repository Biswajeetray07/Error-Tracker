import { Types } from "mongoose";
import { config } from "../config.js";
import { AlertModel, IssueModel, ProjectModel } from "../models/index.js";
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
  const message: AlertMessage = {
    reason: alert.reason as "new_issue" | "regression",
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
    previousFix: alert.reason === "regression" ? resolution?.note : undefined,
    url: issueUrl(project._id.toString(), issue._id.toString()),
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
