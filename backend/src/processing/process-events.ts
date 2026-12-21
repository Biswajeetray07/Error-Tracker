import mongoose, { Types, type ClientSession } from "mongoose";
import { scrubEvent } from "tracewise-sdk/scrub";
import { AlertModel, EventModel, IssueModel } from "../models/index.js";
import type { EventJobData } from "../jobs.js";
import { computeFingerprint, type Fingerprint } from "./fingerprint.js";
import { noteReleases } from "./releases.js";

export type ProcessOutcome = "new_issue" | "grouped" | "regression" | "duplicate";
export type ProcessResult = {
  outcome: ProcessOutcome;
  issueId: string;
  /** Set when this event created an alert (new issue or regression) */
  alertId?: string;
};

/** Retries when another worker wrote the same new issue / event at the same moment. */
const MAX_ATTEMPTS = 3;

type Prepared = {
  data: EventJobData;
  /** projectId|eventId */
  eventKey: string;
  /** projectId|fingerprint */
  issueKey: string;
  fp: Fingerprint;
  timestamp: Date;
  receivedAt: Date;
};

type IssueState = {
  _id: Types.ObjectId;
  status: string;
  releases: string[];
  resolution?: { fixedInRelease?: string | null } | null;
};

function prepare(raw: EventJobData): Prepared {
  // Remove personal data BEFORE anything is stored or grouped. The SDK already
  // does this, but an old or third-party client might not: never trust it.
  const data: EventJobData = { ...raw, event: scrubEvent(raw.event) };
  const fp = computeFingerprint(data.event);
  const receivedAt = new Date(data.receivedAt);
  const sentAt = new Date(data.event.timestamp);
  return {
    data,
    eventKey: `${data.projectId}|${data.event.eventId}`,
    issueKey: `${data.projectId}|${fp.fingerprint}`,
    fp,
    // A client clock that runs ahead must not push lastSeen into the future.
    timestamp: sentAt > receivedAt ? receivedAt : sentAt,
    receivedAt,
  };
}

function isDuplicateKeyError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { code?: number; writeErrors?: { code?: number }[] };
  return e.code === 11000 || (e.writeErrors ?? []).some((w) => w.code === 11000);
}

/**
 * Does a new event mean a resolved issue is back?
 * - No "fixed in release" recorded, or the event has no release: yes.
 * - The event is from the release that was supposed to fix it: yes.
 * - The event is from a release we had never seen this error in: yes (new deploy).
 * - The event is from an older release still running somewhere: no, the
 *   fix just hasn't reached those servers yet.
 */
export function isRegression(issue: IssueState, release: string | undefined): boolean {
  if (issue.status !== "resolved") return false;
  const fixedIn = issue.resolution?.fixedInRelease;
  if (!fixedIn || !release) return true;
  if (release === fixedIn) return true;
  return !issue.releases.includes(release);
}

/**
 * Store a batch of events and group them into issues.
 *
 * The whole batch is ONE MongoDB transaction: create new issues, insert the
 * events, bump each issue's counters. Either all of it is saved or none of it,
 * so a crash halfway can never leave an event stored but not counted.
 *
 * Batching is what makes bursts cheap: 100 events of the same bug become one
 * insertMany + ONE update of the issue, instead of 100 competing updates.
 *
 * Idempotency: events already in MongoDB (or repeated inside the batch) are
 * reported as "duplicate" and not counted again. If another worker inserts the
 * same event or issue at the same moment, the unique index rejects it, the
 * transaction rolls back, and the batch is retried from a fresh read.
 */
export async function processEvents(batch: EventJobData[]): Promise<ProcessResult[]> {
  const items = batch.map(prepare);

  for (let attempt = 1; ; attempt++) {
    try {
      // transaction() also retries by itself on write conflicts.
      const results = await mongoose.connection.transaction((session) => writeBatch(items, session));
      // Outside the transaction, and never fails the batch: if it threw, the
      // retried batch would see its events as duplicates and lose their alerts.
      await noteReleases(batch.map((b) => ({ projectId: b.projectId, release: b.event.release, at: new Date(b.receivedAt) }))).catch(
        (e: Error) => console.error(`Could not record releases: ${e.message}`),
      );
      return results;
    } catch (err) {
      if (isDuplicateKeyError(err) && attempt < MAX_ATTEMPTS) continue;
      throw err;
    }
  }
}

function groupBy<T>(list: T[], key: (item: T) => string) {
  const map = new Map<string, T[]>();
  for (const item of list) {
    const k = key(item);
    const group = map.get(k);
    if (group) group.push(item);
    else map.set(k, [item]);
  }
  return map;
}

async function writeBatch(items: Prepared[], session: ClientSession): Promise<ProcessResult[]> {
  const results: ProcessResult[] = new Array(items.length);

  // --- 1. Skip events that were already processed -------------------------
  const byProject = groupBy(items, (i) => i.data.projectId);
  const stored = await EventModel.find(
    {
      $or: [...byProject].map(([projectId, list]) => ({
        projectId,
        eventId: { $in: list.map((i) => i.data.event.eventId) },
      })),
    },
    { projectId: 1, eventId: 1, issueId: 1 },
  )
    .session(session)
    .lean();
  const storedIssue = new Map(stored.map((e) => [`${e.projectId}|${e.eventId}`, e.issueId.toString()]));

  const fresh: number[] = []; // indexes of events to store
  const firstIndexOf = new Map<string, number>(); // eventKey -> first index in this batch
  const repeatedInBatch: number[] = [];

  items.forEach((item, idx) => {
    const prior = storedIssue.get(item.eventKey);
    if (prior) {
      results[idx] = { outcome: "duplicate", issueId: prior };
    } else if (firstIndexOf.has(item.eventKey)) {
      repeatedInBatch.push(idx);
    } else {
      firstIndexOf.set(item.eventKey, idx);
      fresh.push(idx);
    }
  });

  if (fresh.length > 0) {
    // --- 2. Find the issues these events belong to, create missing ones -----
    const firstOfIssue = new Map<string, Prepared>();
    for (const idx of fresh) {
      const item = items[idx]!;
      if (!firstOfIssue.has(item.issueKey)) firstOfIssue.set(item.issueKey, item);
    }

    const existing = await IssueModel.find(
      {
        $or: [...firstOfIssue.values()].map((i) => ({
          projectId: i.data.projectId,
          fingerprint: i.fp.fingerprint,
        })),
      },
      { projectId: 1, fingerprint: 1, status: 1, releases: 1, resolution: 1 },
    )
      .session(session)
      .lean();

    const issues = new Map<string, IssueState>(
      existing.map((i) => [`${i.projectId}|${i.fingerprint}`, i as IssueState]),
    );

    const created = new Set<string>();
    const newIssues = [];
    for (const [issueKey, item] of firstOfIssue) {
      if (issues.has(issueKey)) continue;
      const _id = new Types.ObjectId();
      newIssues.push({
        _id,
        projectId: item.data.projectId,
        fingerprint: item.fp.fingerprint,
        title: item.fp.title,
        culprit: item.fp.culprit,
        firstSeen: item.timestamp,
        lastSeen: item.timestamp,
      });
      issues.set(issueKey, { _id, status: "unresolved", releases: [] });
      created.add(issueKey);
    }
    if (newIssues.length > 0) await IssueModel.insertMany(newIssues, { session });

    // --- 3. Insert the events --------------------------------------------
    await EventModel.insertMany(
      fresh.map((idx) => {
        const { data, issueKey, timestamp, receivedAt } = items[idx]!;
        const { event } = data;
        return {
          eventId: event.eventId,
          projectId: data.projectId,
          issueId: issues.get(issueKey)!._id,
          exceptionType: event.exception.type,
          message: event.exception.message,
          stacktrace: event.stacktrace,
          platform: event.platform,
          release: event.release,
          environment: event.environment,
          service: event.service,
          requestId: event.requestId,
          user: event.user,
          tags: event.tags,
          breadcrumbs: event.breadcrumbs,
          timestamp,
          receivedAt,
        };
      }),
      { session },
    );

    // --- 4. One counter update per issue ---------------------------------
    type Totals = {
      count: number;
      first: Date;
      last: Date;
      releases: Set<string>;
      services: Set<string>;
      environments: Set<string>;
      regressed: boolean;
    };
    const totals = new Map<string, Totals>();
    const announcedNew = new Set<string>();

    for (const idx of fresh) {
      const item = items[idx]!;
      const issue = issues.get(item.issueKey)!;
      const release = item.data.event.release;

      let t = totals.get(item.issueKey);
      if (!t) {
        t = {
          count: 0,
          first: item.timestamp,
          last: item.timestamp,
          releases: new Set(),
          services: new Set(),
          environments: new Set(),
          regressed: false,
        };
        totals.set(item.issueKey, t);
      }
      t.count++;
      if (item.timestamp < t.first) t.first = item.timestamp;
      if (item.timestamp > t.last) t.last = item.timestamp;
      if (release) t.releases.add(release);
      if (item.data.event.service) t.services.add(item.data.event.service);
      if (item.data.event.environment) t.environments.add(item.data.event.environment);

      let outcome: ProcessOutcome = "grouped";
      if (created.has(item.issueKey) && !announcedNew.has(item.issueKey)) {
        outcome = "new_issue";
        announcedNew.add(item.issueKey);
      } else if (!t.regressed && isRegression(issue, release)) {
        outcome = "regression";
        t.regressed = true;
      }
      results[idx] = { outcome, issueId: issue._id.toString() };
    }

    // --- 5. Alerts (outbox), in the same transaction ----------------------
    // A new issue or a regression gets exactly one alert record. Because it
    // is saved together with the issue, it can't be lost or doubled.
    const alerts = [];
    for (const idx of fresh) {
      const result = results[idx]!;
      if (result.outcome !== "new_issue" && result.outcome !== "regression") continue;
      const { data } = items[idx]!;
      const _id = new Types.ObjectId();
      alerts.push({
        _id,
        projectId: data.projectId,
        issueId: result.issueId,
        reason: result.outcome,
        release: data.event.release,
        service: data.event.service,
        environment: data.event.environment,
      });
      result.alertId = _id.toString();
    }
    if (alerts.length > 0) await AlertModel.insertMany(alerts, { session });

    await IssueModel.bulkWrite(
      [...totals].map(([issueKey, t]) => {
        // Remember every release / service / environment the issue appeared in.
        const addToSet: Record<string, { $each: string[] }> = {};
        if (t.releases.size > 0) addToSet.releases = { $each: [...t.releases] };
        if (t.services.size > 0) addToSet.services = { $each: [...t.services] };
        if (t.environments.size > 0) addToSet.environments = { $each: [...t.environments] };

        return {
          updateOne: {
            filter: { _id: issues.get(issueKey)!._id },
            update: {
              $inc: { eventCount: t.count },
              $max: { lastSeen: t.last },
              $min: { firstSeen: t.first },
              ...(Object.keys(addToSet).length > 0 ? { $addToSet: addToSet } : {}),
              ...(t.regressed ? { $set: { status: "unresolved" } } : {}),
            },
          },
        };
      }),
      { session },
    );
  }

  // Events repeated inside this batch: duplicates of their first copy.
  for (const idx of repeatedInBatch) {
    const first = results[firstIndexOf.get(items[idx]!.eventKey)!]!;
    results[idx] = { outcome: "duplicate", issueId: first.issueId };
  }

  return results;
}
