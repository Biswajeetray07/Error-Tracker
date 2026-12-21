import { ReleaseModel } from "../models/index.js";

export interface SeenRelease {
  projectId: string;
  release: string | null | undefined;
  /** Server time it was received */
  at: Date;
}

/** One entry per project + release, with the earliest and latest time in the batch. */
export function collectReleases(seen: SeenRelease[]): { projectId: string; name: string; first: Date; last: Date }[] {
  const byKey = new Map<string, { projectId: string; name: string; first: Date; last: Date }>();
  for (const s of seen) {
    const name = s.release?.trim();
    if (!name) continue;
    const key = `${s.projectId}\n${name}`;
    const entry = byKey.get(key);
    if (!entry) byKey.set(key, { projectId: s.projectId, name, first: s.at, last: s.at });
    else {
      if (s.at < entry.first) entry.first = s.at;
      if (s.at > entry.last) entry.last = s.at;
    }
  }
  return [...byKey.values()];
}

/**
 * Remember which releases are running. One bulk upsert per batch.
 * Two workers may insert the same new release at once: the unique index
 * rejects one of them, and the second try updates the row the other created.
 */
export async function noteReleases(seen: SeenRelease[]): Promise<void> {
  const releases = collectReleases(seen);
  if (releases.length === 0) return;
  const ops = releases.map((r) => ({
    updateOne: {
      filter: { projectId: r.projectId, name: r.name },
      update: { $min: { firstSeen: r.first }, $max: { lastSeen: r.last } },
      upsert: true,
    },
  }));
  try {
    await ReleaseModel.bulkWrite(ops, { ordered: false });
  } catch (err) {
    if ((err as { code?: number }).code !== 11000 && !String(err).includes("E11000")) throw err;
    await ReleaseModel.bulkWrite(ops, { ordered: false });
  }
}
