// Creates the Atlas Vector Search index used to find similar issues (Phase 11).
// Run once per database: npm run ai:index
// (Only on MongoDB Atlas: a plain local MongoDB has no vector search.)
import mongoose from "mongoose";
import { VECTOR_INDEX } from "../src/ai/analyze.js";
import { EMBEDDING_DIMENSIONS } from "../src/ai/embeddings.js";
import { connectDB, disconnectDB } from "../src/db.js";
import { IssueModel } from "../src/models/index.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await connectDB();
  const issues = IssueModel.collection;

  type IndexInfo = { name: string; status?: string; queryable?: boolean };
  const find = async () => (await issues.listSearchIndexes(VECTOR_INDEX).toArray()) as IndexInfo[];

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
    await issues.createSearchIndex({
      name: VECTOR_INDEX,
      type: "vectorSearch",
      definition: {
        fields: [
          // Voyage embeddings; cosine similarity = how close two errors are in meaning
          { type: "vector", path: "embedding", numDimensions: EMBEDDING_DIMENSIONS, similarity: "cosine" },
          // Search only inside one project
          { type: "filter", path: "projectId" },
        ],
      },
    });
    console.log(`Creating vector index "${VECTOR_INDEX}" on issues.embedding (${EMBEDDING_DIMENSIONS} dimensions)...`);
  } else {
    console.log(`Vector index "${VECTOR_INDEX}" already exists.`);
  }

  // Atlas builds it in the background (usually under a minute on a small cluster)
  for (let i = 0; i < 60; i++) {
    const [index] = await find();
    if (index?.queryable) {
      console.log(`Index "${VECTOR_INDEX}" is ready (status: ${index.status ?? "READY"}).`);
      return;
    }
    if (i % 5 === 0) console.log(`  status: ${index?.status ?? "pending"}...`);
    await sleep(3000);
  }
  console.log("Still building after 3 minutes. Run this again later to check; the worker works without it meanwhile.");
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => (mongoose.connection.readyState ? disconnectDB() : undefined));
