// Acceptance test for the fix agent's preview (Phase 12c).
//
//   npm run test:preview                (project "Demo Shop")
//   npm run test:preview -- "My Shop"   (another project with a connected repo)
//
// Needs: the Demo Shop's repo connected in Settings (check passing), the
// SPRING20 crash sent at least once (docs/demo-shop-bugs.md, bug 1), MONGODB_URI
// on Atlas, LLM_* and VOYAGE_API_KEY in .env. Does not need the API, the worker
// or Redis: the agent runs inside this script. Takes 1-5 minutes (free AI tiers).
//
// It prepares a real preview for the SPRING20 issue (it shows up on the issue
// page too) and checks that nothing was written to GitHub.
import { markFixFailed, prepareFix } from "../src/agent/preview.js";
import { isTestFile } from "../src/agent/code-map.js";
import { diffLines, formatDiff } from "../src/agent/diff.js";
import { aiConfig, config } from "../src/config.js";
import { connectDB, disconnectDB } from "../src/db.js";
import { github, repoPath } from "../src/github/client.js";
import { decryptSecret } from "../src/github/secrets.js";
import { branchHead } from "../src/agent/repo.js";
import { EventModel, FixModel, IssueModel, ProjectModel } from "../src/models/index.js";
import { Checks } from "./lib/client.js";

const HANDLER = 'app.post("/checkout") handler';

/** Branches named tracewise/... (12d will create them on Apply; a preview must not) */
async function agentBranches(token: string, repo: string): Promise<string[]> {
  const res = await github(token, "GET", repoPath(repo, "git", "matching-refs", "heads", "tracewise"));
  if (res.status !== 200) throw new Error(`Listing branches failed (${res.status})`);
  return (res.data as { ref: string }[]).map((r) => r.ref);
}

async function main() {
  if (!aiConfig.summaries || !aiConfig.embeddings) throw new Error("Set LLM_API_KEY, LLM_MODEL and VOYAGE_API_KEY in backend/.env first.");
  if (!config.SECRETS_KEY) throw new Error("Set SECRETS_KEY in backend/.env first.");
  const name = process.argv[2] ?? "Demo Shop";
  await connectDB();
  const project = await ProjectModel.findOne({ name, github: { $exists: true } }).select("+github.tokenEncrypted").lean();
  if (!project?.github) throw new Error(`No project named "${name}" with a connected GitHub repo. Connect it in Settings first.`);
  const gh = project.github;
  const token = decryptSecret(gh.tokenEncrypted, config.SECRETS_KEY);

  const event = await EventModel.findOne({ projectId: project._id, message: /reading 'percent'/ }).sort({ timestamp: -1 }).lean();
  if (!event) throw new Error("No SPRING20 crash yet: start the shop (npm start) and send bug 1 from docs/demo-shop-bugs.md, then run this again.");
  const issue = (await IssueModel.findById(event.issueId).lean())!;
  console.log(`Project "${name}": ${gh.repo} (${gh.branch})`);
  console.log(`Issue: ${issue.title}  (AI analysis: ${issue.ai?.status ?? "none"})\n`);

  const headBefore = await branchHead(token, gh.repo, gh.branch);
  const branchesBefore = await agentBranches(token, gh.repo);

  // A new attempt, like clicking "Fix the error" (not "Try another way": no approach to avoid)
  await FixModel.updateMany({ issueId: issue._id, status: { $in: ["preparing", "ready"] } }, { $set: { status: "replaced" }, $unset: { progress: 1 } });
  const attempt = (await FixModel.countDocuments({ issueId: issue._id })) + 1;
  const created = await FixModel.create({ projectId: project._id, issueId: issue._id, status: "preparing", progress: "Starting", attempt });

  const c = new Checks();
  try {
    const started = Date.now();
    const fixId = created._id.toString();
    const result = await prepareFix(fixId, (line) => console.log(`  ${line}`)).catch(async (err: unknown) => {
      await markFixFailed(fixId, err instanceof Error ? err.message : String(err));
      throw err;
    });
    console.log(`  -> ${result} in ${Math.round((Date.now() - started) / 1000)} s\n`);
    const fix = (await FixModel.findById(created._id).lean())!;

    c.check("Preview ready", "ready", fix.status);
    if (fix.status !== "ready") {
      for (const f of fix.failures ?? []) console.log(`  failure: ${f}`);
    }
    for (const r of fix.rejected ?? []) console.log(`  draft sent back (${r.step}): ${(r.problems ?? []).join(" | ")}`);

    c.check("Crash mapped to the function", "applyPromo", fix.crash?.symbol ?? null);
    c.check("Crash mapped to the file", "src/checkout/promo.ts", fix.crash?.path ?? null);
    c.check("Based on a commit id", true, /^[0-9a-f]{40}$/.test(fix.commit ?? ""));

    const plan = fix.plan as
      | { cause: string; approach: string; behaviourChange: string; changes: { file: string; symbol: string }[]; test: { file: string; name: string } }
      | undefined;
    if (plan) {
      console.log(`Cause:     ${plan.cause}`);
      console.log(`Approach:  ${plan.approach}`);
      console.log(`Behaviour: ${plan.behaviourChange || "-"}`);
      console.log(`Changes:   ${plan.changes.map((ch) => `${ch.symbol} (${ch.file})`).join(", ")}`);
      console.log(`New test:  "${plan.test.name}" in ${plan.test.file}\n`);
    }
    // Either fix is fine: the function that crashed, or its caller
    const changesPromo = plan?.changes.some((ch) => ch.file === "src/checkout/promo.ts" && ch.symbol === "applyPromo") ?? false;
    const changesHandler = plan?.changes.some((ch) => ch.file === "src/server.ts" && ch.symbol === HANDLER) ?? false;
    c.check("Plan changes applyPromo or the /checkout handler", true, changesPromo || changesHandler);
    c.check("Plan's new test goes in a test file", true, isTestFile(plan?.test.file ?? ""));

    const files = fix.files ?? [];
    for (const f of files) {
      console.log(formatDiff(f.path!, diffLines(f.before ?? "", f.after ?? ""), Boolean(f.created)));
      console.log("");
    }
    c.check("Every planned file is in the diff", true, (plan?.changes ?? []).every((ch) => files.some((f) => f.path === ch.file)));
    c.check("A test file is changed or created", true, files.some((f) => f.isTest));
    c.check("Existing test files: lines only added", true, files.filter((f) => f.isTest && !f.created).every((f) => f.removed === 0));

    console.log("Who uses the changed code:");
    for (const u of fix.impact ?? []) console.log(`  ${u.from} (${u.path}:${u.line})${u.isTest ? " [test]" : ""}${u.effect ? ` -> ${u.effect}` : ""}`);
    c.check(
      "Impact list includes the /checkout handler (if applyPromo changes)",
      true,
      !changesPromo || (fix.impact ?? []).some((u) => u.path === "src/server.ts" && u.from === HANDLER),
    );

    console.log("\nSafety checks:");
    for (const s of fix.safety ?? []) console.log(`  ${s.ok ? "✓" : "✗"} ${s.name}: ${s.detail}`);
    c.check("Safety checks run", 10, (fix.safety ?? []).length);
    c.check("All safety checks pass", true, (fix.safety ?? []).every((s) => s.ok));

    const sourceIds = new Set((issue.ai?.sources ?? []).map((s) => s.id));
    console.log("\nWhy:");
    for (const w of fix.why ?? []) console.log(`  ${w.text} ${(w.sources ?? []).map((s) => `[${s}]`).join("")}`);
    c.check("Why: only real source ids", true, (fix.why ?? []).every((w) => (w.sources ?? []).every((s) => sourceIds.has(s))));
    for (const r of fix.risks ?? []) console.log(`  risk: ${r}`);
    for (const w of fix.warnings ?? []) console.log(`  warning: ${w}`);

    // Nothing written to GitHub
    c.check("GitHub: branch head unchanged", headBefore, await branchHead(token, gh.repo, gh.branch));
    c.check("GitHub: no new tracewise/ branches", JSON.stringify(branchesBefore), JSON.stringify(await agentBranches(token, gh.repo)));
  } finally {
    console.log("");
    process.exitCode = c.report() ? 1 : 0;
    await disconnectDB();
  }
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
  await disconnectDB();
});
