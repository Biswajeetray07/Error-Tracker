// Acceptance test for live updates (Phase 17): the worker -> Redis pub/sub -> API -> the
// dashboard's Server-Sent Events stream.
// Needs the API (npm run dev) and the worker (npm run worker) running.
//
//   npm run test:live
//
// A test user opens the live stream of two projects, sends errors to one of them with its
// server key, and checks what each stream receives.
import { randomUUID } from "node:crypto";
import { Types } from "mongoose";
import { connectDB, disconnectDB } from "../src/db.js";
import { deleteProjectAndData } from "../src/services/project-data.js";
import { createVerifiedUser, deleteTestUsers } from "./lib/accounts.js";
import { BASE_URL, Checks, SessionClient, sdkSend } from "./lib/client.js";

const run = Date.now();
const owner = `live-a-${run}@example.com`;
const stranger = `live-b-${run}@example.com`;
const PASSWORD = "correct-horse-battery";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Update = { issues: { id: string; kinds: string[] }[] };

/** An open SSE stream: collects "ready" and "update" messages until closed */
class Stream {
  ready = false;
  updates: Update[] = [];
  private controller = new AbortController();

  static async open(path: string, token: string): Promise<{ status: number; stream?: Stream }> {
    const s = new Stream();
    const res = await fetch(`${BASE_URL}${path}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      signal: s.controller.signal,
    });
    if (res.status !== 200 || !res.body) {
      await res.body?.cancel();
      return { status: res.status };
    }
    void s.read(res.body);
    return { status: res.status, stream: s };
  }

  private async read(body: ReadableStream<Uint8Array>) {
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for await (const chunk of body) {
        buffer += decoder.decode(chunk, { stream: true });
        let end: number;
        while ((end = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const event = /^event: (.*)$/m.exec(frame)?.[1];
          const data = /^data: (.*)$/m.exec(frame)?.[1];
          if (event === "ready") this.ready = true;
          if (event === "update" && data) this.updates.push(JSON.parse(data) as Update);
        }
      }
    } catch {
      // closed by close()
    }
  }

  /** Waits until an update mentions `issueId` with `kind` (or any issue, without arguments) */
  async waitFor(match: (u: Update) => boolean, timeoutMs = 10_000): Promise<Update | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.updates.find(match);
      if (found) return found;
      await sleep(100);
    }
    return null;
  }

  close() {
    this.controller.abort();
  }
}

function crash(bug: string) {
  return {
    eventId: randomUUID(),
    timestamp: new Date().toISOString(),
    platform: "node",
    exception: { type: "TypeError", message: `live test: ${bug}` },
    stacktrace: [{ function: bug, file: "/app/live.ts", line: 7, column: 3, inApp: true }],
  };
}

const kindsOf = (u: Update | null, issueId?: string) =>
  (u?.issues.find((i) => !issueId || i.id === issueId)?.kinds ?? []).sort().join(",");

async function main() {
  await connectDB();
  const t = new Checks();
  const a = new SessionClient();
  const b = new SessionClient();
  const projectIds: string[] = [];
  const streams: Stream[] = [];

  try {
    await createVerifiedUser(owner, "Live A", PASSWORD);
    await createVerifiedUser(stranger, "Live B", PASSWORD);
    await a.login(owner, PASSWORD);
    await b.login(stranger, PASSWORD);

    const shop = (await a.post("/api/dashboard/projects", { name: "Live shop" })).body.project;
    const blog = (await a.post("/api/dashboard/projects", { name: "Live blog" })).body.project;
    projectIds.push(shop.id, blog.id);
    const livePath = (id: string) => `/api/dashboard/projects/${id}/live`;

    // --- Who may listen ----------------------------------------------------------------
    t.check("No login -> 401", 401, (await Stream.open(livePath(shop.id), "")).status);
    t.check("Another user's project -> 404", 404, (await Stream.open(livePath(shop.id), b.accessToken)).status);

    const shopOpen = await Stream.open(livePath(shop.id), a.accessToken);
    const blogOpen = await Stream.open(livePath(blog.id), a.accessToken);
    t.check("Owner opens the stream -> 200", 200, shopOpen.status);
    const shopStream = shopOpen.stream!;
    const blogStream = blogOpen.stream!;
    streams.push(shopStream, blogStream);
    await sleep(500);
    t.check("Stream says it is connected (ready)", true, shopStream.ready);

    // --- A new issue, then another event of it ------------------------------------------
    const sentAt = Date.now();
    t.check("Crash sent with the server key -> 202", 202, await sdkSend("/api/v1/events", shop.apiKey, crash("applyCoupon")));
    const first = await shopStream.waitFor((u) => u.issues.length > 0);
    t.check("Update arrives for the new issue", "new", kindsOf(first));
    const firstMs = Date.now() - sentAt;
    t.check(`... within 5 s of the crash (took ${firstMs} ms)`, true, firstMs < 5000);
    const issueId = first?.issues[0]?.id ?? "";

    const before = shopStream.updates.length;
    await sdkSend("/api/v1/events", shop.apiKey, crash("applyCoupon"));
    const second = await shopStream.waitFor((u) => shopStream.updates.indexOf(u) >= before && u.issues.some((i) => i.id === issueId));
    t.check("Same bug again -> update 'event' for the same issue", "event", kindsOf(second, issueId));

    // --- A burst is grouped into few messages --------------------------------------------
    const burstStart = shopStream.updates.length;
    const started = Date.now();
    await Promise.all(Array.from({ length: 300 }, () => sdkSend("/api/v1/events", shop.apiKey, crash("applyCoupon"))));
    await sleep(2500); // the last events are stored and their update sent
    const seconds = Math.ceil((Date.now() - started) / 1000);
    const burstUpdates = shopStream.updates.length - burstStart;
    t.check(
      `300 events -> at most one update a second (${burstUpdates} updates in ${seconds} s)`,
      true,
      burstUpdates >= 1 && burstUpdates <= seconds + 1,
    );

    // --- Other projects hear nothing ------------------------------------------------------
    t.check("The other project's stream got no updates", 0, blogStream.updates.length);
  } finally {
    for (const s of streams) s.close();
    await sleep(1500); // let the last events land before cleanup
    for (const id of projectIds) await deleteProjectAndData({ _id: new Types.ObjectId(id) });
    await deleteTestUsers([owner, stranger]);
    await disconnectDB();
  }

  process.exitCode = t.report() ? 1 : 0;
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
  await disconnectDB();
});
