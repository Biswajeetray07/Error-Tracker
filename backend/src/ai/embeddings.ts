// Embeddings with Voyage AI: text -> a list of numbers. Similar meaning gives
// similar numbers, so MongoDB Atlas Vector Search can find "issues like this
// one" (Phase 11, EMBEDDING_MODEL) and "code that does this" (Phase 12b,
// CODE_EMBEDDING_MODEL, a model trained on code).
// API: https://docs.voyageai.com/reference/embeddings-api
import { config } from "../config.js";
import { PermanentAiError, providerError } from "./errors.js";

/** Must match numDimensions of the Atlas vector index on issues (scripts/ai-index.ts) */
export const EMBEDDING_DIMENSIONS = 1024;

export interface EmbedOptions {
  model: string;
  /** "document" for stored texts, "query" for a search question */
  inputType: "document" | "query";
  /** Leave out to get the model's default size */
  dimensions?: number;
}

/** Embeds several texts in one request; the vectors come back in the same order. */
export async function voyageEmbed(inputs: string[], options: EmbedOptions): Promise<number[][]> {
  if (!config.VOYAGE_API_KEY) throw new PermanentAiError("VOYAGE_API_KEY is not set in backend/.env");
  if (inputs.length === 0) return [];

  const res = await fetch("https://api.voyageai.com/v1/embeddings", {
    method: "POST",
    headers: { authorization: `Bearer ${config.VOYAGE_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      input: inputs,
      model: options.model,
      input_type: options.inputType,
      ...(options.dimensions ? { output_dimension: options.dimensions } : {}),
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw await providerError(`Voyage AI (${options.model})`, res);

  const body = (await res.json()) as { data?: { embedding?: number[]; index?: number }[] };
  const rows = [...(body.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const vectors = rows.map((r) => r.embedding ?? []);
  const size = options.dimensions ?? vectors[0]?.length ?? 0;
  if (vectors.length !== inputs.length || size === 0 || vectors.some((v) => v.length !== size)) {
    throw new PermanentAiError(
      `Voyage AI (${options.model}) returned ${vectors.length} vectors of ${vectors[0]?.length ?? 0} numbers, expected ${inputs.length}${options.dimensions ? ` of ${options.dimensions}` : ""}`,
    );
  }
  return vectors;
}

/** Embedding of one issue (Phase 11 similar-issue search) */
export async function embed(text: string): Promise<number[]> {
  const [vector] = await voyageEmbed([text], { model: config.EMBEDDING_MODEL, inputType: "document", dimensions: EMBEDDING_DIMENSIONS });
  return vector!;
}
