// Builds the message body for the alert webhook. The URL decides the format:
// Discord and Slack get their own message layout; any other URL gets plain
// JSON (handy for custom integrations and for our tests).

export type AlertMessage = {
  reason: "new_issue" | "regression" | "fix_failed" | "test";
  projectId: string;
  projectName: string;
  issueId?: string;
  title: string;
  culprit?: string | null;
  eventCount?: number;
  firstSeen?: Date;
  release?: string | null;
  service?: string | null;
  environment?: string | null;
  /** For a regression: the fix note written when it was resolved */
  previousFix?: string | null;
  /** Link to the issue in the dashboard */
  url?: string;
  /** Link to the AI fix agent on the issue page (only when the project's repo is connected and AI is on) */
  fixUrl?: string;
};

const HEADLINES = {
  new_issue: "🔴 New issue",
  regression: "🔁 Regression: a resolved issue is happening again",
  fix_failed: "⚠️ The fix did not work: this error happened in a release that contains the merged fix",
  test: "✅ Test alert from Tracewise",
} as const;

const COLORS = { new_issue: 0xe5484d, regression: 0xf5a623, fix_failed: 0xf5a623, test: 0x30a46c } as const;

const FIX_LINK_TEXT = "Fix the error";

function details(m: AlertMessage): [string, string][] {
  const rows: [string, string | null | undefined][] = [
    ["Project", m.projectName],
    ["Service", m.service],
    ["Release", m.release],
    ["Environment", m.environment],
    ["Events so far", m.eventCount !== undefined ? String(m.eventCount) : undefined],
    ["First seen", m.firstSeen?.toISOString()],
    [m.reason === "fix_failed" ? "Merged fix" : "Previous fix", m.previousFix],
  ];
  return rows.filter((r): r is [string, string] => Boolean(r[1]));
}

function discord(m: AlertMessage) {
  return {
    username: "Tracewise",
    content: HEADLINES[m.reason],
    embeds: [
      {
        title: m.title.slice(0, 256),
        ...(m.url ? { url: m.url } : {}),
        description:
          [(m.culprit ?? "").slice(0, 3800), m.fixUrl ? `[${FIX_LINK_TEXT}](${m.fixUrl})` : ""].filter(Boolean).join("\n\n") || undefined,
        color: COLORS[m.reason],
        fields: details(m).map(([name, value]) => ({ name, value: value.slice(0, 1024), inline: true })),
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

/** Slack treats &, < and > as markup. */
function slackEscape(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function slack(m: AlertMessage) {
  const title = slackEscape(m.title);
  const linked = m.url ? `<${m.url}|${title}>` : title;
  return {
    text: `${HEADLINES[m.reason]}: ${m.title}`, // shown in notifications
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            `*${HEADLINES[m.reason]}*\n${linked}${m.culprit ? `\n\`${slackEscape(m.culprit)}\`` : ""}` +
            (m.fixUrl ? `\n<${m.fixUrl}|${FIX_LINK_TEXT}>` : ""),
        },
      },
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: details(m)
              .map(([k, v]) => `*${k}:* ${slackEscape(v)}`)
              .join("  ·  "),
          },
        ],
      },
    ],
  };
}

function generic(m: AlertMessage) {
  return {
    type:
      m.reason === "new_issue"
        ? "issue.new"
        : m.reason === "regression"
          ? "issue.regression"
          : m.reason === "fix_failed"
            ? "fix.failed"
            : "test",
    project: { id: m.projectId, name: m.projectName },
    issue: m.issueId
      ? { id: m.issueId, title: m.title, culprit: m.culprit, eventCount: m.eventCount, firstSeen: m.firstSeen }
      : null,
    trigger: { release: m.release, service: m.service, environment: m.environment },
    previousFix: m.previousFix ?? null,
    url: m.url ?? null,
    fixUrl: m.fixUrl ?? null,
  };
}

export function buildWebhookBody(webhookUrl: string, message: AlertMessage): object {
  if (/^https:\/\/(discord|discordapp)\.com\/api\/webhooks\//.test(webhookUrl)) return discord(message);
  if (/^https:\/\/hooks\.slack\.com\//.test(webhookUrl)) return slack(message);
  return generic(message);
}
