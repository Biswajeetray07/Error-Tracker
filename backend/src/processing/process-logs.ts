import { scrubLog } from "tracewise-sdk/scrub";
import { LogEntryModel } from "../models/index.js";
import type { LogsJobData } from "../jobs.js";
import { noteReleases } from "./releases.js";

function isOnlyDuplicateKeyErrors(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { code?: number; writeErrors?: { code?: number; err?: { code?: number } }[] };
  const writeErrors = e.writeErrors ?? [];
  if (writeErrors.length === 0) return e.code === 11000;
  return writeErrors.every((w) => (w.code ?? w.err?.code) === 11000);
}

/**
 * Store one batch of log lines.
 *
 * Each line gets the id "<jobId>:<index>". If this job is retried after a
 * partial insert, the lines that were already stored hit the unique _id and
 * are skipped; only the missing ones are added. No transaction needed: each
 * line is independent.
 *
 * @returns how many lines were newly stored
 */
export async function processLogs(jobId: string, data: LogsJobData): Promise<number> {
  const receivedAt = new Date(data.receivedAt);

  const docs = data.logs.map((raw, i) => {
    // Remove personal data before storing (see process-events.ts)
    const log = scrubLog(raw);
    const sentAt = new Date(log.timestamp);
    return {
      _id: `${jobId}:${i}`,
      projectId: data.projectId,
      requestId: log.requestId,
      service: log.service,
      release: log.release,
      level: log.level,
      message: log.message,
      attributes: log.attributes,
      // A client clock that runs ahead must not put logs in the future.
      timestamp: sentAt > receivedAt ? receivedAt : sentAt,
      receivedAt,
    };
  });

  let stored: number;
  try {
    // ordered: false -> keep inserting after a duplicate instead of stopping.
    const inserted = await LogEntryModel.insertMany(docs, { ordered: false });
    stored = inserted.length;
  } catch (err) {
    if (!isOnlyDuplicateKeyErrors(err)) throw err;
    const e = err as { insertedDocs?: unknown[]; result?: { insertedCount?: number } };
    stored = e.insertedDocs?.length ?? e.result?.insertedCount ?? 0;
  }

  // Which release is running (the fix agent checks this to confirm a fix in production)
  await noteReleases(docs.map((d) => ({ projectId: data.projectId, release: d.release, at: receivedAt }))).catch((err: Error) =>
    console.error(`Could not record releases: ${err.message}`),
  );
  return stored;
}
