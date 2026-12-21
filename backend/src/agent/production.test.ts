import { describe, expect, it } from "vitest";
import { buildWebhookBody, type AlertMessage } from "../alerts/format.js";
import { collectReleases } from "../processing/releases.js";
import { compareContains } from "./git-write.js";
import { productionVerdict, type ReleaseCheck } from "./production.js";

const MIN = 60_000;
const t0 = new Date("2026-12-21T10:00:00Z");
const at = (minutes: number) => new Date(t0.getTime() + minutes * MIN);
const check = (release: string, contains: boolean | null, seenAtMinute: number): ReleaseCheck => ({ release, contains, firstSeen: at(seenAtMinute) });

describe("productionVerdict (Fix confirmed in production)", () => {
  it("waits while no release with the fix has been seen", () => {
    expect(productionVerdict([], [], at(60), 30 * MIN)).toEqual({ state: "waiting" });
    // Old code still running, or a release GitHub doesn't know: not the fix
    expect(productionVerdict([check("old", false, 1), check("dev", null, 2)], ["old", "dev"], at(60), 30 * MIN)).toEqual({ state: "waiting" });
  });

  it("watches a release with the fix until the quiet period is over", () => {
    expect(productionVerdict([check("new", true, 5)], [], at(20), 30 * MIN)).toEqual({ state: "watching", release: "new", since: at(5), confirmBy: at(35) });
  });

  it("confirms after the quiet period, naming the FIRST release with the fix", () => {
    const checks = [check("newer", true, 20), check("new", true, 5)];
    expect(productionVerdict(checks, [], at(35), 30 * MIN)).toEqual({ state: "confirmed", release: "new", since: at(5) });
  });

  it("does not blame the fix for crashes in releases without it (old servers still running)", () => {
    const checks = [check("old", false, 1), check("new", true, 5)];
    expect(productionVerdict(checks, ["old"], at(40), 30 * MIN).state).toBe("confirmed");
  });

  it("reports a regression when a release with the fix crashes, even after the quiet period", () => {
    const checks = [check("new", true, 5), check("newer", true, 50)];
    expect(productionVerdict(checks, ["newer"], at(90), 30 * MIN)).toEqual({ state: "regressed", release: "newer" });
    expect(productionVerdict(checks, ["new"], at(10), 30 * MIN)).toEqual({ state: "regressed", release: "new" });
  });
});

describe("compareContains (GitHub compare merge commit...release)", () => {
  it("only ahead and identical mean the release has the merge commit", () => {
    expect(compareContains("ahead")).toBe(true);
    expect(compareContains("identical")).toBe(true);
    expect(compareContains("behind")).toBe(false);
    expect(compareContains("diverged")).toBe(false);
  });
});

describe("collectReleases", () => {
  it("keeps one entry per project and release, with the first and last time seen", () => {
    const p = "p1";
    const out = collectReleases([
      { projectId: p, release: "abc", at: at(3) },
      { projectId: p, release: "abc", at: at(1) },
      { projectId: p, release: " ", at: at(1) },
      { projectId: p, release: undefined, at: at(1) },
      { projectId: "p2", release: "abc", at: at(2) },
    ]);
    expect(out).toEqual([
      { projectId: p, name: "abc", first: at(1), last: at(3) },
      { projectId: "p2", name: "abc", first: at(2), last: at(2) },
    ]);
  });
});

describe("alert links to the fix agent", () => {
  const message: AlertMessage = {
    reason: "new_issue",
    projectId: "p1",
    projectName: "Demo Shop",
    issueId: "i1",
    title: "TypeError: boom",
    url: "http://localhost:5173/projects/p1/issues/i1",
    fixUrl: "http://localhost:5173/projects/p1/issues/i1#fix",
  };

  it("Discord, Slack and plain JSON all carry the Fix the error link", () => {
    const discord = JSON.stringify(buildWebhookBody("https://discord.com/api/webhooks/1/x", message));
    expect(discord).toContain("[Fix the error](http://localhost:5173/projects/p1/issues/i1#fix)");
    const slack = JSON.stringify(buildWebhookBody("https://hooks.slack.com/services/x", message));
    expect(slack).toContain("<http://localhost:5173/projects/p1/issues/i1#fix|Fix the error>");
    expect(buildWebhookBody("https://example.com/hook", message)).toMatchObject({ fixUrl: message.fixUrl });
  });

  it("has no link when the agent can't run for the project", () => {
    const discord = JSON.stringify(buildWebhookBody("https://discord.com/api/webhooks/1/x", { ...message, fixUrl: undefined }));
    expect(discord).not.toContain("Fix the error");
  });

  it("says plainly when a merged fix did not work", () => {
    const body = buildWebhookBody("https://example.com/hook", { ...message, reason: "fix_failed", previousFix: "Pull request #2" });
    expect(body).toMatchObject({ type: "fix.failed", previousFix: "Pull request #2" });
  });
});
