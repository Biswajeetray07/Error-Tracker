import { Schema, model, type Types } from "mongoose";
import type { CodeSymbol, StoredFile } from "../agent/code-map.js";

// The fix agent's knowledge of a connected repo (Phase 12b), rebuilt from
// GitHub; safe to delete (the next build recreates it).

/** One source file of the app: its code map (parsed) and a short summary (AI) */
const codeFileSchema = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    /** Path inside the app, as in stack traces: "src/checkout/promo.ts" */
    path: { type: String, required: true },
    /** Git blob sha = hash of the content; unchanged sha = nothing to redo */
    blobSha: { type: String, required: true },
    size: Number,
    lines: Number,
    isTest: Boolean,
    parseVersion: Number,
    /** Set when the file could not be parsed (it is kept, without a code map) */
    parseError: String,
    symbols: [{ _id: false, name: String, kind: String, line: Number, endLine: Number, exported: Boolean, signature: String }],
    imports: [{ _id: false, from: String, typeOnly: Boolean, names: [{ _id: false, imported: String, local: String }] }],
    exports: [{ _id: false, local: String, exported: String }],
    reexports: [{ _id: false, from: String, star: Boolean, names: [{ _id: false, imported: String, exported: String }] }],
    refs: [{ _id: false, from: String, name: String, line: Number, kind: String }],
    /** 2-4 sentences by the model; null for test files */
    summary: String,
    /** Blob sha the summary was written for */
    summaryBlobSha: String,
    summaryModel: String,
    /** Blob sha the code-search chunks were made from */
    chunksBlobSha: String,
  },
  { timestamps: true },
);
codeFileSchema.index({ projectId: 1, path: 1 }, { unique: true });

/** One function (or type, or constant) with its embedding, for code search */
const codeChunkSchema = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    path: { type: String, required: true },
    blobSha: String,
    symbol: String,
    kind: String,
    line: Number,
    endLine: Number,
    /** The code (with its doc comment), as stored in the repo */
    text: String,
    /** Voyage code embedding; searched by the Atlas index "code_embedding" (npm run agent:index) */
    embedding: { type: [Number], select: false },
    model: String,
  },
  { timestamps: true },
);
codeChunkSchema.index({ projectId: 1, path: 1 });

/** A stored code file, as plain data (lean) */
export interface CodeFileDoc extends StoredFile {
  _id: Types.ObjectId;
  projectId: Types.ObjectId;
  blobSha: string;
  size?: number;
  lines?: number;
  parseVersion?: number;
  parseError?: string;
  symbols: CodeSymbol[];
  summary?: string | null;
  summaryBlobSha?: string | null;
  summaryModel?: string | null;
  chunksBlobSha?: string | null;
}

export const CodeFileModel = model("CodeFile", codeFileSchema);
export const CodeChunkModel = model("CodeChunk", codeChunkSchema);
