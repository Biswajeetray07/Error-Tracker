// The fix agent's knowledge of a connected repo (Phase 12b). Built in the
// worker ("agent" queue) from the branch's latest commit:
//
//   1. file list (GitHub tree)       -> which source files the app has
//   2. code map (TypeScript parser)  -> functions, types, who calls whom   [no AI]
//   3. file summaries (LLM)          -> 2-4 sentences per file             [cached by content]
//   4. code search (Voyage code model + Atlas Vector Search)               [cached by content]
//   5. TRACEWISE.md                  -> the user's rules for the agent
//
// Rebuilding is cheap: files whose content (git blob sha) did not change are
// not downloaded, summarised or embedded again.
import { Types } from "mongoose";
import { scrubText } from "tracewise-sdk/scrub";
import { voyageEmbed } from "../ai/embeddings.js";
import { PermanentAiError } from "../ai/errors.js";
import { chat } from "../ai/llm.js";
import { aiConfig, config } from "../config.js";
import { decryptSecret } from "../github/secrets.js";
import { CodeChunkModel, CodeFileModel, ProjectModel, type CodeFileDoc } from "../models/index.js";
import { batchByTokens, makeChunks, type ChunkDraft } from "./chunks.js";
import { CodeMap, PARSE_VERSION, parseSource, type ParsedFile } from "./code-map.js";
import { branchHead, findRulesFile, pickCodeFiles, readBlob, readRulesFile, repoTree } from "./repo.js";

/** Atlas Vector Search index on codechunks.embedding (created by `npm run agent:index`) */
export const CODE_VECTOR_INDEX = "code_embedding";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

// Voyage's free tier: 3 requests and 10K tokens per minute. Batches of about
// 4.5K tokens, 30 s apart, stay under both.
const EMBED_BATCH_TOKENS = 4500;
const EMBED_BATCH_GAP_MS = 30_000;
const MAX_SUMMARY_INPUT_CHARS = 8000;
/** After this many failed summaries in one build, stop asking (the provider is likely down) */
const MAX_SUMMARY_FAILURES = 3;

export interface BuildResult {
  commit: string;
  files: number;
  testFiles: number;
  symbols: number;
  summaries: number;
  chunks: number;
  skippedFiles: number;
  /** Work done in this build (all 0 = nothing had changed) */
  fetched: number;
  summarised: number;
  embedded: number;
  rulesFound: boolean;
  warnings: string[];
}

/** Retry a call to a free-tier API: rate limits (429) and timeouts usually pass after a short wait. */
async function withRetry<T>(fn: () => Promise<T>, onWait: (seconds: number) => Promise<unknown>, waits = [20, 40, 60]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const wait = waits[attempt];
      if (err instanceof PermanentAiError || wait === undefined) throw err;
      await onWait(wait);
      await sleep(wait * 1000);
    }
  }
}

/** Run `fn` on every item, at most `limit` at a time */
async function runLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]!);
  });
  await Promise.all(workers);
}

// --- Summaries ----------------------------------------------------------------------------

const SUMMARY_SYSTEM =
  "You describe source files for a developer who has not seen the code. Reply with 2 to 4 plain sentences " +
  "(no lists, no headings, no code blocks): what the file is for, what its main functions or types do, and " +
  "which other files, packages or outside services it relies on. Describe only what the code shows. " +
  "Do not judge the code, do not point out bugs and do not suggest changes.";

async function summarizeFile(path: string, text: string): Promise<string> {
  const code = text.length > MAX_SUMMARY_INPUT_CHARS ? `${text.slice(0, MAX_SUMMARY_INPUT_CHARS)}\n[... file cut here]` : text;
  const answer = await chat(
    [
      { role: "system", content: SUMMARY_SYSTEM },
      // Same scrubbing as the root-cause analysis: no personal data or keys reach the model
      { role: "user", content: `File: ${path}\n\n${scrubText(code)}` },
    ],
    // Same answer limit as the root-cause analysis: Qwen may think before answering, and a smaller limit can cut the answer off
    { maxTokens: 2048 },
  );
  return answer.replace(/\s+/g, " ").trim().slice(0, 1200);
}

// --- Build ------------------------------------------------------------------------------------

const EMPTY_PARSE: ParsedFile = { symbols: [], imports: [], exports: [], reexports: [], refs: [] };

export async function buildKnowledge(projectId: string, log: (line: string) => void = () => {}): Promise<BuildResult> {
  const project = await ProjectModel.findById(projectId).select("+github.tokenEncrypted").lean();
  if (!project) throw new PermanentAiError("Project not found");
  const gh = project.github;
  if (!gh) throw new PermanentAiError("No GitHub repository connected");
  if (!config.SECRETS_KEY) throw new PermanentAiError("SECRETS_KEY is not set in backend/.env");
  let token: string;
  try {
    token = decryptSecret(gh.tokenEncrypted, config.SECRETS_KEY);
  } catch {
    throw new PermanentAiError("The stored GitHub token can't be read (SECRETS_KEY changed?): paste it again in Settings");
  }

  const pid = project._id;
  const rootDir = gh.rootDir ?? "";
  const progress = async (text: string) => {
    log(text);
    await ProjectModel.updateOne({ _id: pid }, { $set: { "codeIndex.progress": text } });
  };
  const startedAt = new Date();
  await ProjectModel.updateOne(
    { _id: pid },
    { $set: { "codeIndex.status": "building", "codeIndex.startedAt": startedAt, "codeIndex.branch": gh.branch }, $unset: { "codeIndex.error": 1 } },
  );

  // 1. Files at the branch's latest commit
  await progress(`Reading the file list of ${gh.repo} (${gh.branch})`);
  const commit = await branchHead(token, gh.repo, gh.branch);
  const tree = await repoTree(token, gh.repo, commit);
  const { files: picked, skipped } = pickCodeFiles(tree.entries, rootDir);
  const warnings: string[] = [];
  if (tree.truncated) warnings.push("The repository is too big for one GitHub file list: some files are missing");
  if (skipped > 0) warnings.push(`${skipped} file(s) left out (bigger than 200 KB, or over the 400-file limit)`);
  if (picked.length === 0) throw new PermanentAiError(`No code files in '${rootDir || "/"}' on '${gh.branch}': is the root folder right?`);

  // 2. Code map: download and parse only new or changed files
  const before = new Map((await CodeFileModel.find({ projectId: pid }).lean<CodeFileDoc[]>()).map((f) => [f.path, f]));
  const texts = new Map<string, string>();
  const changed = picked.filter((f) => {
    const old = before.get(f.path);
    return !old || old.blobSha !== f.sha || old.parseVersion !== PARSE_VERSION;
  });
  let fetched = 0;
  await runLimited(changed, 4, async (file) => {
    const text = await readBlob(token, gh.repo, file.sha);
    texts.set(file.path, text);
    let parsed = EMPTY_PARSE;
    let parseError: string | null = null;
    try {
      parsed = parseSource(file.path, text);
    } catch (err) {
      parseError = errorText(err).slice(0, 300);
    }
    await CodeFileModel.updateOne(
      { projectId: pid, path: file.path },
      {
        $set: { blobSha: file.sha, size: file.size, lines: text.split("\n").length, isTest: file.isTest, parseVersion: PARSE_VERSION, ...parsed, ...(parseError ? { parseError } : {}) },
        ...(parseError ? {} : { $unset: { parseError: 1 } }),
      },
      { upsert: true },
    );
    fetched++;
    if (fetched % 10 === 0 || fetched === changed.length) await progress(`Reading new and changed files (${fetched}/${changed.length})`);
  });

  // Files that are gone from the repo
  const paths = picked.map((f) => f.path);
  await CodeFileModel.deleteMany({ projectId: pid, path: { $nin: paths } });
  await CodeChunkModel.deleteMany({ projectId: pid, path: { $nin: paths } });

  // 5. The user's rules for the agent
  const rules = await readRulesFile(token, gh.repo, findRulesFile(tree.entries, rootDir));

  let files = await CodeFileModel.find({ projectId: pid }).lean<CodeFileDoc[]>();
  const textOf = async (f: CodeFileDoc) => {
    let text = texts.get(f.path);
    if (text === undefined) {
      text = await readBlob(token, gh.repo, f.blobSha);
      texts.set(f.path, text);
    }
    return text;
  };

  // 3. Summaries of new and changed app files (tests are described by what they import)
  let summarised = 0;
  if (aiConfig.summaries) {
    const need = files.filter((f) => !f.isTest && f.summaryBlobSha !== f.blobSha);
    let failures = 0;
    for (const [i, f] of need.entries()) {
      await progress(`Summarising files (${i + 1}/${need.length}): ${f.path}`);
      try {
        const text = await textOf(f);
        const summary = await withRetry(
          () => summarizeFile(f.path, text),
          (s) => progress(`Waiting ${s} s for the AI (free-tier limit), then summarising ${f.path}`),
        );
        await CodeFileModel.updateOne({ _id: f._id }, { $set: { summary, summaryBlobSha: f.blobSha, summaryModel: config.LLM_MODEL } });
        summarised++;
      } catch (err) {
        failures++;
        warnings.push(`No summary for ${f.path}: ${errorText(err).slice(0, 200)}`);
        if (err instanceof PermanentAiError || failures >= MAX_SUMMARY_FAILURES) {
          warnings.push("Stopped writing summaries for this build; the next build tries again");
          break;
        }
      }
    }
  } else {
    warnings.push("File summaries are off (set LLM_API_KEY + LLM_MODEL in backend/.env)");
  }

  // 4. Code search: embed the functions of new and changed app files
  let embedded = 0;
  if (aiConfig.embeddings) {
    const need = files.filter((f) => !f.isTest && f.chunksBlobSha !== f.blobSha);
    const drafts: (ChunkDraft & { fileId: Types.ObjectId; blobSha: string })[] = [];
    for (const f of need) {
      for (const c of makeChunks(f.path, f.symbols, await textOf(f))) drafts.push({ ...c, fileId: f._id, blobSha: f.blobSha });
    }
    const vectors = new Map<(typeof drafts)[number], number[]>();
    const written = new Set<string>();
    /** Save every file whose chunks all have their vectors */
    const saveFinished = async () => {
      for (const f of need) {
        if (written.has(f.path)) continue;
        const own = drafts.filter((d) => d.path === f.path);
        if (!own.every((d) => vectors.has(d))) continue;
        await CodeChunkModel.deleteMany({ projectId: pid, path: f.path });
        if (own.length > 0) {
          await CodeChunkModel.insertMany(
            own.map((d) => ({ projectId: pid, path: d.path, blobSha: d.blobSha, symbol: d.symbol, kind: d.kind, line: d.line, endLine: d.endLine, text: d.text, embedding: vectors.get(d), model: config.CODE_EMBEDDING_MODEL })),
          );
        }
        await CodeFileModel.updateOne({ _id: f._id }, { $set: { chunksBlobSha: f.blobSha } });
        written.add(f.path);
      }
    };

    const batches = batchByTokens(drafts, EMBED_BATCH_TOKENS);
    for (const [i, batch] of batches.entries()) {
      if (i > 0) {
        await progress(`Waiting for Voyage's free-tier limit (batch ${i + 1}/${batches.length} next)`);
        await sleep(EMBED_BATCH_GAP_MS);
      }
      await progress(`Indexing code for search (batch ${i + 1}/${batches.length}, ${batch.length} functions)`);
      const result = await withRetry(
        () => voyageEmbed(batch.map((d) => scrubText(d.text)), { model: config.CODE_EMBEDDING_MODEL, inputType: "document" }),
        (s) => progress(`Waiting ${s} s for Voyage (free-tier limit)`),
        [60, 60, 90],
      );
      batch.forEach((d, j) => vectors.set(d, result[j]!));
      embedded += batch.length;
      await saveFinished();
    }
    await saveFinished(); // files with no chunks at all
  } else {
    warnings.push("Code search is off (set VOYAGE_API_KEY in backend/.env)");
  }

  // Counts for the Settings page
  files = await CodeFileModel.find({ projectId: pid }).lean<CodeFileDoc[]>();
  const result: BuildResult = {
    commit,
    files: files.length,
    testFiles: files.filter((f) => f.isTest).length,
    symbols: files.reduce((n, f) => n + f.symbols.length, 0),
    summaries: files.filter((f) => f.summary && f.summaryBlobSha === f.blobSha).length,
    chunks: await CodeChunkModel.countDocuments({ projectId: pid }),
    skippedFiles: skipped,
    fetched,
    summarised,
    embedded,
    rulesFound: rules !== null,
    warnings,
  };
  const { rulesFound: _rulesFound, ...counts } = result;
  await ProjectModel.updateOne(
    { _id: pid },
    {
      $set: Object.fromEntries(
        Object.entries({ ...counts, status: "ready", builtAt: new Date(), startedAt, branch: gh.branch, rules }).map(([k, v]) => [`codeIndex.${k}`, v]),
      ),
      $unset: { "codeIndex.progress": 1, "codeIndex.error": 1 },
    },
  );
  return result;
}

// --- Using the knowledge (12c onwards) ----------------------------------------------------------

/** The code map of a project's repo, from the last build */
export async function loadCodeMap(projectId: string | Types.ObjectId): Promise<CodeMap> {
  return new CodeMap(await CodeFileModel.find({ projectId }).lean<CodeFileDoc[]>());
}

export interface CodeSearchHit {
  path: string;
  symbol: string;
  kind: string;
  line: number;
  endLine: number;
  text: string;
  score: number;
}

/** Embedding of a search question. Waits and retries on Voyage's free-tier limit (3 requests per minute). */
export async function embedQuery(query: string): Promise<number[]> {
  const [vector] = await withRetry(
    () => voyageEmbed([scrubText(query)], { model: config.CODE_EMBEDDING_MODEL, inputType: "query" }),
    async () => {},
    [20, 40, 60],
  );
  return vector!;
}

/**
 * Functions whose code matches a question in meaning, e.g. "percentage discount for a promo code".
 * Pass the question, or its embedding from embedQuery() to search again without asking Voyage again.
 */
export async function searchCode(projectId: string | Types.ObjectId, query: string | number[], limit = 5): Promise<CodeSearchHit[]> {
  const vector = typeof query === "string" ? await embedQuery(query) : query;
  return CodeChunkModel.collection
    .aggregate<CodeSearchHit>([
      {
        $vectorSearch: {
          index: CODE_VECTOR_INDEX,
          path: "embedding",
          queryVector: vector,
          numCandidates: Math.max(100, limit * 20),
          limit,
          filter: { projectId: new Types.ObjectId(projectId) },
        },
      },
      { $project: { _id: 0, path: 1, symbol: 1, kind: 1, line: 1, endLine: 1, text: 1, score: { $meta: "vectorSearchScore" } } },
    ])
    .toArray();
}

// --- State changes used by the API and the worker ------------------------------------------------

export function markKnowledgeQueued(projectId: string) {
  return ProjectModel.updateOne(
    { _id: projectId },
    { $set: { "codeIndex.status": "queued", "codeIndex.requestedAt": new Date(), "codeIndex.progress": "Waiting for the worker" }, $unset: { "codeIndex.error": 1 } },
  );
}

export function markKnowledgeFailed(projectId: string, error: string) {
  return ProjectModel.updateOne(
    { _id: projectId },
    { $set: { "codeIndex.status": "failed", "codeIndex.error": error.slice(0, 500) }, $unset: { "codeIndex.progress": 1 } },
  );
}

/** Disconnecting the repo, or switching to another repo or folder: the old knowledge goes */
export async function forgetKnowledge(projectId: string) {
  await Promise.all([
    CodeFileModel.deleteMany({ projectId }),
    CodeChunkModel.deleteMany({ projectId }),
    ProjectModel.updateOne({ _id: projectId }, { $unset: { codeIndex: 1 } }),
  ]);
}
