// Chat with any OpenAI-compatible API (default: Groq, console.groq.com).
// NVIDIA NIM, OpenRouter, a local Ollama, ... work too: change LLM_BASE_URL,
// LLM_API_KEY and LLM_MODEL in backend/.env, no code change.
// (Phase 11 started on NVIDIA NIM; its free Kimi model took over 180 s per answer.)
import { config } from "../config.js";
import { PermanentAiError, providerError } from "./errors.js";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export interface ChatOptions {
  /** Longest answer allowed (default 2048). Smaller = fewer tokens counted against free-tier limits. */
  maxTokens?: number;
  /** Another model id at the same provider (default LLM_MODEL) */
  model?: string;
}

export async function chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
  if (!config.LLM_API_KEY || !config.LLM_MODEL) {
    throw new PermanentAiError("LLM_API_KEY and LLM_MODEL must be set in backend/.env");
  }
  const model = options.model ?? config.LLM_MODEL;

  const res = await fetch(`${config.LLM_BASE_URL.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${config.LLM_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.2, // low: we want a careful answer, not a creative one
      // The answer is a short JSON object. Kept small because free tiers (Groq)
      // limit tokens per minute, and the limit may count this reserve too.
      max_tokens: options.maxTokens ?? 2048,
      stream: false,
    }),
    // Free endpoints can be slow, and reasoning models think before answering
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok) throw await providerError(`AI provider (${model})`, res);
  if (res.status === 202) {
    throw new PermanentAiError(`${model} answers asynchronously (202), which is not supported: pick another model`);
  }

  const body = (await res.json()) as { choices?: { message?: { content?: string | null } }[] };
  const content = body.choices?.[0]?.message?.content ?? "";
  // Some reasoning models put their thinking in <think>...</think> before the answer
  const answer = content.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  if (!answer) throw new Error(`${model} returned an empty answer`);
  return answer;
}
