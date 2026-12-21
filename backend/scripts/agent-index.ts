// Creates the Atlas Vector Search index for the fix agent's code search (Phase 12b).
// Run once per database: npm run agent:index
// The vector size is not hard-coded: one sample embedding from CODE_EMBEDDING_MODEL tells it.
import mongoose from "mongoose";
import { voyageEmbed } from "../src/ai/embeddings.js";
import { CODE_VECTOR_INDEX } from "../src/agent/knowledge.js";
import { config } from "../src/config.js";
import { connectDB, disconnectDB } from "../src/db.js";
import { CodeChunkModel } from "../src/models/index.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (!config.VOYAGE_API_KEY) throw new Error("Set VOYAGE_API_KEY in backend/.env first.");

  console.log(`Asking Voyage for one sample embedding (${config.CODE_EMBEDDING_MODEL})...`);
  const [sample] = await voyageEmbed(["function add(a: number, b: number) { return a + b; }"], {
    model: config.CODE_EMBEDDING_MODEL,
    inputType: "document",
  });
  const dimensions = sample!.length;
  console.log(`${config.CODE_EMBEDDING_MODEL} gives ${dimensions} numbers per embedding.`);

  await connectDB();
  const chunks = CodeChunkModel.collection;

  type IndexInfo = { name: string; status?: string; queryable?: boolean; latestDefinition?: { fields?: { type: string; numDimensions?: number }[] } };
  const find = async () => (await chunks.listSearchIndexes(CODE_VECTOR_INDEX).toArray()) as IndexInfo[];

  let existing: IndexInfo[];
  try {
    existing = await find();
  } catch (err) {
    throw new Error(
      `This database has no vector search (${err instanceof Error ? err.message : err}).\n` +
        "MONGODB_URI must point to MongoDB Atlas (see Phase 11 in docs/ROADMAP.md).",
    );
  }

  if (existing.length === 0) {
    await chunks.createSearchIndex({
      name: CODE_VECTOR_INDEX,
      type: "vectorSearch",
      definition: {
        fields: [
          { type: "vector", path: "embedding", numDimensions: dimensions, similarity: "cosine" },
          // Search only inside one project's repo
          { type: "filter", path: "projectId" },
        ],
      },
    });
    console.log(`Creating vector index "${CODE_VECTOR_INDEX}" on codechunks.embedding (${dimensions} dimensions)...`);
  } else {
    const current = existing[0]?.latestDefinition?.fields?.find((f) => f.type === "vector")?.numDimensions;
    console.log(`Vector index "${CODE_VECTOR_INDEX}" already exists (${current ?? "?"} dimensions).`);
    if (current && current !== dimensions) {
      console.log(
        `It does not match ${config.CODE_EMBEDDING_MODEL} (${dimensions}). Delete the index "${CODE_VECTOR_INDEX}" in Atlas ` +
          "(Database > Atlas Search), run this again, then rebuild each repo's knowledge in Settings.",
      );
      process.exitCode = 1;
      return;
    }
  }

  for (let i = 0; i < 60; i++) {
    const [index] = await find();
    if (index?.queryable) {
      console.log(`Index "${CODE_VECTOR_INDEX}" is ready (status: ${index.status ?? "READY"}).`);
      return;
    }
    if (i % 5 === 0) console.log(`  status: ${index?.status ?? "pending"}...`);
    await sleep(3000);
  }
  console.log("Still building after 3 minutes. Run this again later to check; knowledge builds work meanwhile (only search waits).");
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => (mongoose.connection.readyState ? disconnectDB() : undefined));
