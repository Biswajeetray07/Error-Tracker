// Acceptance test for the fix agent's repo knowledge (Phase 12b).
//
//   npm run test:knowledge                (project "Demo Shop")
//   npm run test:knowledge -- "My Shop"   (another project with a connected repo)
//
// Needs: the project's GitHub repo connected in Settings, MONGODB_URI on Atlas,
// `npm run agent:index` done once, LLM_* and VOYAGE_API_KEY in .env.
// Does not need the API, the worker or Redis: the build runs inside this script.
// First run: 1-3 minutes (summaries + embeddings, free tiers). The second build
// in this script must reuse everything (0 files read, summarised or embedded).
//
// The checks use the demo shop's real code (github.com/<you>/tracewise-demo-shop).
import { aiConfig } from "../src/config.js";
import { buildKnowledge, embedQuery, loadCodeMap, searchCode, type CodeSearchHit } from "../src/agent/knowledge.js";
import { connectDB, disconnectDB } from "../src/db.js";
import { CodeFileModel, ProjectModel } from "../src/models/index.js";
import { Checks } from "./lib/client.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Atlas indexes new vectors within seconds: retry a search that comes back empty.
 * The question is embedded once (Voyage's free tier allows 3 requests per minute);
 * only the Atlas search is repeated.
 */
async function search(projectId: string, query: string): Promise<CodeSearchHit[]> {
  const vector = await embedQuery(query);
  for (let i = 0; i < 10; i++) {
    const hits = await searchCode(projectId, vector, 3);
    if (hits.length > 0) return hits;
    await sleep(3000);
  }
  return [];
}

async function main() {
  if (!aiConfig.summaries || !aiConfig.embeddings) {
    throw new Error("Set LLM_API_KEY, LLM_MODEL and VOYAGE_API_KEY in backend/.env first.");
  }
  const name = process.argv[2] ?? "Demo Shop";
  await connectDB();
  const project = await ProjectModel.findOne({ name, github: { $exists: true } }).lean();
  if (!project?.github) throw new Error(`No project named "${name}" with a connected GitHub repo. Connect it in Settings first.`);
  const projectId = project._id.toString();
  console.log(`Project "${name}": ${project.github.repo} (${project.github.branch}, root folder "${project.github.rootDir || "/"}")\n`);

  // A build started from Settings may be running in the worker: let it finish first
  for (let i = 0; i < 100; i++) {
    const state = (await ProjectModel.findById(projectId).lean())?.codeIndex;
    if (state?.status !== "building" && state?.status !== "queued") break;
    if (i === 0) console.log("A build from Settings is running in the worker; waiting for it...");
    await sleep(3000);
  }

  const c = new Checks();
  try {
    console.log("Build 1:");
    const first = await buildKnowledge(projectId, (line) => console.log(`  ${line}`));
    console.log(`  -> ${first.files} files (${first.testFiles} tests), ${first.symbols} symbols, ${first.summaries} summaries, ${first.chunks} searchable`);
    for (const w of first.warnings) console.log(`  warning: ${w}`);

    c.check("Built from a commit id", true, /^[0-9a-f]{40}$/.test(first.commit));
    c.check("All 5 shop test files recognised as tests", 5, first.testFiles);
    c.check("TRACEWISE.md rules found", true, first.rulesFound);
    c.check("Every app file has a summary", first.files - first.testFiles, first.summaries);

    // --- Code map -----------------------------------------------------------------------
    const map = await loadCodeMap(projectId);
    const promo = { path: "src/checkout/promo.ts", name: "applyPromo" };
    c.check("Stack frame promo.ts:23 -> function", "applyPromo", map.symbolAt("src/checkout/promo.ts", 23)?.name ?? null);
    c.check("Stack frame server.ts:37 -> route handler", 'app.post("/checkout") handler', map.symbolAt("src/server.ts", 37)?.name ?? null);

    const callers = map.callersOf(promo);
    c.check("applyPromo is called by the /checkout handler", true, callers.some((u) => u.path === "src/server.ts" && u.from === 'app.post("/checkout") handler' && u.kind === "call"));
    c.check("applyPromo is called by its test file", true, callers.some((u) => u.path === "src/checkout/promo.test.ts"));
    c.check("applyPromo calls round2 (money.ts)", true, map.calleesOf(promo).some((u) => u.target.path === "src/money.ts" && u.target.name === "round2"));
    c.check("applyPromo uses the Promo type", true, map.calleesOf(promo).some((u) => u.target.name === "Promo" && u.kind === "type"));
    c.check("Tests for promo.ts", JSON.stringify(["src/checkout/promo.test.ts"]), JSON.stringify(map.testsFor("src/checkout/promo.ts")));
    c.check(
      "refundedAmount (gateway.ts) is called by refundOrder (orders.ts)",
      true,
      map.callersOf({ path: "src/payments/gateway.ts", name: "refundedAmount" }).some((u) => u.path === "src/orders.ts" && u.from === "refundOrder"),
    );

    console.log("\nImpact list for applyPromo (what 12c will show in the preview):");
    for (const u of callers) console.log(`  ${u.kind} from ${u.from} (${u.path}:${u.line})`);
    const promoFile = await CodeFileModel.findOne({ projectId, path: "src/checkout/promo.ts" }).lean();
    console.log(`\nSummary of src/checkout/promo.ts:\n  ${promoFile?.summary ?? "(none)"}`);

    // --- Code search ------------------------------------------------------------------------
    const queries: [string, string, string][] = [
      ["percentage discount from a promo code", "src/checkout/promo.ts", "Search: promo discount -> promo.ts in the top 3"],
      ["shipping price depending on the country", "src/shipping.ts", "Search: shipping price -> shipping.ts in the top 3"],
      ["amount refunded by the payment provider", "src/payments/gateway.ts", "Search: refund amount -> gateway.ts in the top 3"],
    ];
    console.log("\nCode search:");
    for (const [query, expected, label] of queries) {
      const hits = await search(projectId, query);
      console.log(`  "${query}"`);
      for (const h of hits) console.log(`    ${h.score.toFixed(3)}  ${h.path}  ${h.symbol}`);
      c.check(label, true, hits.some((h) => h.path === expected));
    }

    // --- Second build: nothing changed, so nothing is redone ---------------------------------------
    console.log("\nBuild 2 (nothing changed):");
    const second = await buildKnowledge(projectId, (line) => console.log(`  ${line}`));
    c.check("Build 2: same commit", first.commit, second.commit);
    c.check("Build 2: files read again", 0, second.fetched);
    c.check("Build 2: files summarised again", 0, second.summarised);
    c.check("Build 2: functions embedded again", 0, second.embedded);
    c.check("Build 2: same number of searchable functions", first.chunks, second.chunks);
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
