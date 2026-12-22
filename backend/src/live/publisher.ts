import { Redis } from "ioredis";
import { liveChannel, type LiveKind, type LiveMessage } from "./channel.js";

/** Changes are collected and sent at most this often per project: a burst of 10,000 events is ~1 message a second */
const FLUSH_EVERY_MS = 1000;

/**
 * The worker's side of live updates: notify() is called after each stored event, AI
 * analysis or fix step; once a second the changes are published per project. Best effort:
 * if Redis is down the news is dropped (dashboards still show everything after a refresh).
 */
export class LivePublisher {
  private readonly redis: Redis;
  /** projectId -> issueId -> what happened */
  private pending = new Map<string, Map<string, Set<LiveKind>>>();
  private timer: NodeJS.Timeout | null = null;

  constructor(redisUrl: string) {
    // Its own connection, failing fast: a publish never waits for Redis to come back
    this.redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
    this.redis.on("error", () => {}); // the worker's other connections already report Redis being down
  }

  notify(projectId: string, issueId: string, kind: LiveKind) {
    let issues = this.pending.get(projectId);
    if (!issues) this.pending.set(projectId, (issues = new Map()));
    let kinds = issues.get(issueId);
    if (!kinds) issues.set(issueId, (kinds = new Set()));
    kinds.add(kind);
    this.timer ??= setTimeout(() => this.flush(), FLUSH_EVERY_MS);
  }

  private flush() {
    this.timer = null;
    const batch = this.pending;
    this.pending = new Map();
    for (const [projectId, issues] of batch) {
      const message: LiveMessage = { issues: [...issues].map(([id, kinds]) => ({ id, kinds: [...kinds] })) };
      this.redis.publish(liveChannel(projectId), JSON.stringify(message)).catch(() => {});
    }
  }

  /** Sends what is pending, then closes the connection (worker shutdown) */
  async close() {
    if (this.timer) clearTimeout(this.timer);
    this.flush();
    await this.redis.quit().catch(() => {});
  }
}
