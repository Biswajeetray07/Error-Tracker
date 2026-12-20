// AI root-cause analysis of one issue (runs in the worker, "ai" queue):
//   1. embedding of the error -> stored on the issue (so future issues can find it)
//   2. Atlas Vector Search -> up to 5 similar issues, resolved ones with a fix note first
//   3. numbered, scrubbed sources: [F..] frames + code, [L..] logs, [I..] similar issues
//   4. the model writes cause / evidence / fix, citing those IDs
//   5. citations are checked on the server; invented ones are removed
import type { Types } from "mongoose";
import { scrubText } from "tracewise-sdk/scrub";
import { aiConfig, config } from "../config.js";
import { EventModel, IssueModel } from "../models/index.js";
import { getEventContext } from "../services/event-context.js";
import { embed } from "./embeddings.js";
import { PermanentAiError } from "./errors.js";
import { chat, type ChatMessage } from "./llm.js";
import {
  buildSources,
  buildUserPrompt,
  checkCitations,
  parseAnswer,
  SYSTEM_PROMPT,
  type FrameInput,
  type LogInput,
  type SimilarInput,
} from "./prompt.js";

/** Name of the Atlas Vector Search index on issues.embedding (created by `npm run ai:index`) */
export const VECTOR_INDEX = "issue_embedding";
const SIMILAR_LIMIT = 5;

type Frame = { function?: string; file?: string; inApp?: boolean };

/** What the embedding is made of: the error type + message + where it happened in the app's code. */
export function embeddingText(exceptionType: string, message: string, frames: Frame[]): string {
  const where = frames
    .filter((f) => f.inApp)
    .slice(0, 5)
    .map((f) => `${f.function || "<anonymous>"} (${f.file ?? "?"})`);
  return scrubText([`${exceptionType}: ${message}`, ...where].join("\n"));
}

/** Similar issues in the same project, by vector search. Resolved ones with a fix note come first. */
export async function findSimilarIssues(
  projectId: Types.ObjectId,
  issueId: Types.ObjectId,
  vector: number[],
): Promise<SimilarInput[]> {
  const rows = await IssueModel.collection
    .aggregate<SimilarInput>([
      {
        $vectorSearch: {
          index: VECTOR_INDEX,
          path: "embedding",
          queryVector: vector,
          numCandidates: 100,
          limit: SIMILAR_LIMIT * 2 + 1,
          filter: { projectId },
        },
      },
      { $match: { _id: { $ne: issueId } } },
      { $project: { title: 1, culprit: 1, status: 1, resolution: 1, score: { $meta: "vectorSearchScore" } } },
    ])
    .toArray();

  const hasFix = (i: SimilarInput) => (i.status === "resolved" && i.resolution?.note ? 1 : 0);
  return rows.sort((a, b) => hasFix(b) - hasFix(a) || b.score - a.score).slice(0, SIMILAR_LIMIT);
}

/** Ask the model; if the reply is not the JSON we asked for, ask once more. */
async function askModel(system: string, user: string) {
  const messages: ChatMessage[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
  const first = await chat(messages);
  const answer = parseAnswer(first);
  if (answer) return answer;

  const second = await chat([
    ...messages,
    { role: "assistant", content: first },
    { role: "user", content: "That was not the JSON object described in the instructions. Reply with only that JSON object." },
  ]);
  const retried = parseAnswer(second);
  if (!retried) throw new Error(`${config.LLM_MODEL} did not return valid JSON (first 200 chars: ${second.slice(0, 200)})`);
  return retried;
}

export async function analyzeIssue(issueId: string): Promise<"done" | "off" | "skipped"> {
  const issue = await IssueModel.findById(issueId).lean();
  if (!issue) return "skipped"; // deleted meanwhile

  const event = await EventModel.findOne({ issueId: issue._id }).sort({ timestamp: -1 }).lean();
  if (!event) throw new PermanentAiError("No stored event for this issue (events are kept 90 days)");
  const frames = (event.stacktrace ?? []) as unknown as FrameInput[];

  // --- 1 + 2. Embedding and similar issues ----------------------------------------
  let similar: SimilarInput[] = [];
  if (aiConfig.embeddings) {
    const vector = await embed(embeddingText(event.exceptionType, event.message, frames as Frame[]));
    await IssueModel.updateOne({ _id: issue._id }, { $set: { embedding: vector } });
    try {
      similar = await findSimilarIssues(issue.projectId, issue._id, vector);
    } catch (err) {
      // Local MongoDB, or the index was not created yet: analyse without similar issues
      console.warn(`Vector search unavailable (${err instanceof Error ? err.message : err}). Run "npm run ai:index" on Atlas.`);
    }
  }

  if (!aiConfig.summaries) {
    await IssueModel.updateOne({ _id: issue._id }, { $set: { "ai.status": "off" } });
    return "off";
  }

  // --- 3. Sources and prompt -----------------------------------------------------------
  const context = await getEventContext(issue.projectId.toString(), event._id.toString());
  const logs = (context?.requestLogs.length ? context.requestLogs : context?.recentLogs ?? []) as unknown as LogInput[];
  const sources = buildSources(frames, logs, similar);
  const userPrompt = buildUserPrompt(
    {
      exceptionType: event.exceptionType,
      message: event.message,
      service: event.service,
      release: event.release,
      environment: event.environment,
      platform: event.platform,
      culprit: issue.culprit,
    },
    sources,
  );
  const fullPrompt = `[system]\n${SYSTEM_PROMPT}\n\n[user]\n${userPrompt}`;
  if (aiConfig.logPrompts) {
    console.log(`\n----- AI prompt for issue ${issueId} (${config.LLM_MODEL}) -----\n${userPrompt}\n----- end of prompt -----\n`);
  }

  // --- 4 + 5. Ask, then check every citation --------------------------------------------
  const answer = checkCitations(await askModel(SYSTEM_PROMPT, userPrompt), sources);
  const cited = new Set(answer.cited);

  await IssueModel.updateOne(
    { _id: issue._id },
    {
      $set: {
        aiPrompt: fullPrompt,
        ai: {
          status: "done",
          cause: answer.cause,
          evidence: answer.evidence,
          fix: answer.fix,
          fixSources: answer.fixSources,
          confidence: answer.confidence,
          sources: sources.filter((s) => cited.has(s.id)),
          inputs: {
            frames: sources.filter((s) => s.kind === "frame").length,
            logs: sources.filter((s) => s.kind === "log").length,
            issues: sources.filter((s) => s.kind === "issue").length,
          },
          similar: similar.map((s) => ({ issueId: s._id.toString(), title: s.title, status: s.status, score: s.score })),
          droppedCitations: answer.droppedCitations,
          droppedClaims: answer.droppedClaims,
          model: config.LLM_MODEL,
          eventId: event._id.toString(),
          generatedAt: new Date(),
        },
      },
    },
  );
  return "done";
}

// Only the status fields change, so a previous summary stays visible while a
// "Regenerate" runs, and after it fails.

/** Mark an issue as waiting for analysis (shown as "Analysing…" in the dashboard). */
export function markAiPending(issueId: string) {
  return IssueModel.updateOne(
    { _id: issueId },
    { $set: { "ai.status": "pending", "ai.requestedAt": new Date() }, $unset: { "ai.error": 1 } },
  );
}

/** The job gave up: show why on the issue page. */
export function markAiFailed(issueId: string, error: string) {
  return IssueModel.updateOne({ _id: issueId }, { $set: { "ai.status": "failed", "ai.error": error.slice(0, 500) } });
}
