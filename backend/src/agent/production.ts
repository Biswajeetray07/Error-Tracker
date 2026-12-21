// Is a merged fix working in production? (Phase 12d-2.) Pure: no database, no
// GitHub, so it is unit-tested on its own. agent/track.ts feeds it.

export interface ReleaseCheck {
  release: string;
  /** null: GitHub doesn't know this release (not a pushed commit, tag or branch) */
  contains: boolean | null;
  firstSeen: Date;
}

export type Verdict =
  /** No release with the fix seen yet (not deployed) */
  | { state: "waiting" }
  /** A release with the fix runs; no crash so far */
  | { state: "watching"; release: string; since: Date; confirmBy: Date }
  | { state: "confirmed"; release: string; since: Date }
  /** This error came from a release that contains the fix */
  | { state: "regressed"; release: string };

/**
 * Decide from the releases seen since the merge, and the releases this issue
 * crashed in. Releases WITHOUT the fix crashing is expected (old servers still
 * running) and never counts against the fix.
 */
export function productionVerdict(checks: ReleaseCheck[], crashedIn: Iterable<string>, now: Date, quietMs: number): Verdict {
  const withFix = checks.filter((c) => c.contains === true).sort((a, b) => a.firstSeen.getTime() - b.firstSeen.getTime());
  const crashed = new Set(crashedIn);
  const back = withFix.find((c) => crashed.has(c.release));
  if (back) return { state: "regressed", release: back.release };

  const first = withFix[0];
  if (!first) return { state: "waiting" };
  const confirmBy = new Date(first.firstSeen.getTime() + quietMs);
  if (now >= confirmBy) return { state: "confirmed", release: first.release, since: first.firstSeen };
  return { state: "watching", release: first.release, since: first.firstSeen, confirmBy };
}
