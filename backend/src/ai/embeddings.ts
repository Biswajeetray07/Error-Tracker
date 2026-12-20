// Embeddings with Voyage AI: text -> 1024 numbers. Similar errors get similar
// numbers, so MongoDB Atlas Vector Search can find "issues like this one".
// API: https://docs.voyageai.com/reference/embeddings-api
import { config } from "../config.js";
import { PermanentAiError, providerError } from "./errors.js";

/** Must match numDimensions of the Atlas vector index (scripts/ai-index.ts) */
export const EMBEDDING_DIMENSIONS = 1024;

export async function embed(text: string): Promise<number[]> {
  if (!config.VOYAGE_API_KEY) throw new PermanentAiError("VOYAGE_API_KEY is not set in backend/.env");

  const res = await fetch("https://api.voyageai.com/v1/embeddings", {
    method: "POST",
    headers: { authorization: `Bearer ${config.VOYAGE_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      input: [text],
      model: config.EMBEDDING_MODEL,
      // Issues are compared with issues, so both sides are "documents"
      input_type: "document",
      output_dimension: EMBEDDING_DIMENSIONS,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw await providerError("Voyage AI", res);

  const body = (await res.json()) as { data?: { embedding?: number[] }[] };
  const vector = body.data?.[0]?.embedding;
  if (!vector || vector.length !== EMBEDDING_DIMENSIONS) {
    throw new PermanentAiError(`Voyage AI returned ${vector?.length ?? "no"} numbers, expected ${EMBEDDING_DIMENSIONS}`);
  }
  return vector;
}
