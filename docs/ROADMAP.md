# Tracewise: Locked Spec & Roadmap

> **This file is the source of truth.** Locked on 2026-12-20.
> Every claim in the resume description below must be backed by a phase **and** a passing acceptance check.
> A claim is not "done" until its check passes. Update the status table after every phase.

---

## 1. The locked description (resume text)

**Tracewise – Error Tracking & Log Correlation Platform with AI Root-Cause Analysis**
**Tech:** TypeScript, Node.js, Express, MongoDB (Mongoose, Atlas Vector Search), Redis, BullMQ, React, Docker

**Overview:** Built an error tracking platform with a drop-in SDK that captures crashes from browser and Node apps along with the logs leading up to them. It groups duplicate errors into one issue by stack-trace fingerprinting, correlates errors and logs across services by request ID, and alerts once per issue instead of once per crash.

**Problem:** Production crashes get lost in logs, and one bad deploy can produce thousands of identical errors that hide the one new bug. Developers also lack the context (release, user, prior actions) to fix them quickly.

**Impact:** Absorbs error bursts through a queue-based ingestion pipeline with idempotent writes. It produces AI root-cause summaries that cite the relevant source lines, logs and similar past issues (retrieved with vector search), and it removes personal data before any model sees it.

**One-line pitch:** Tracewise catches every crash with the logs that led to it, groups a thousand duplicates into one issue, alerts you once, and uses AI to explain the likely cause, citing the code and past fixes it's based on.

> After Phase 13 (Docker + burst test), add **one measured line** to Impact (e.g. events/sec ingested, 1 issue + 1 alert for an N-event burst, 0 duplicates on retry). **Only numbers actually measured.**

---

## 2. Locked decisions

| Area | Decision | Why |
|---|---|---|
| Database | **MongoDB + Mongoose** (no Postgres, no Prisma) | Postgres is already shown in CollabDocs; this project shows MongoDB |
| Vector search | **MongoDB Atlas Vector Search** (Atlas M0 free tier, or `mongodb/mongodb-atlas-local` image in Docker) | Replaces pgvector |
| API framework | **Express 5** | User's choice |
| Queue | **BullMQ on Redis** (Redis via WSL Ubuntu until Docker) | Burst absorption, retries |
| Frontend | **React + Vite + TypeScript** | |
| Docker | **Last phase only** (Phase 13; the fix agent was moved before it on 2026-12-21) | Build the full site first |
| API keys | **SDK keys are write-only** (`/api/v1`: send events/logs). Reading is only via `/api/dashboard` with user login (Phase 9). Sent as `x-api-key` (Node) or `?key=` (browser, Phase 7). **CORS `*` on `/api/v1` only**; no CORS on `/api/auth` / `/api/dashboard` | SDK keys are visible inside browser apps, so they must never be able to read data |
| Language | TypeScript everywhere (backend, SDK, dashboard) | |
| AI model (Phase 11) | **Any OpenAI-compatible chat API**, set in `.env` (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`). Default: **Groq** free tier (switched from NVIDIA NIM 2026-12-20: its free Kimi model timed out at 180 s); NVIDIA NIM still works by changing `.env`. **No paid AI APIs** (user decision 2026-12-20) | Free; switching provider = changing 3 env vars |
| Fix agent model (Phase 12) | Start with the same **Qwen model on Groq** as Phase 11 (`qwen/qwen3.8-27b`, user decision 2026-12-20); optional `AGENT_MODEL` in `.env` to try another model without code changes. **Starter choice**: which model to use long-term is decided later (optionally benchmark Qwen against one stronger model with `npm run test:agent` and compare fix rates) | Already works well on our root-cause task; tests decide whether a fix is accepted, so a weaker model only lowers the fix rate |
| Embeddings (Phase 11) | **Voyage AI `voyage-4`**, 1024 dimensions (`VOYAGE_API_KEY`) | 200M free tokens; same vectors for all issues |

---

## 3. Claim → proof table (update **Status** as phases finish)

| # | Claim | Phase(s) | Acceptance check (must pass) | Status |
|---|---|---|---|---|
| C1 | Drop-in SDK for **Node** apps | 6 | `npm i` the SDK into demo-app, 3-line `init()`, an uncaught exception appears in the dashboard | ✅ SDK (`npm run test:sdk`: route + async errors captured and stored) + dashboard (9b: the demo's `applyCoupon` TypeError listed and opened) |
| C2 | Drop-in SDK for **browser** apps | 7 | Script/package in a demo web page; a thrown error appears in the dashboard | ✅ SDK (`npm run test:browser`) + dashboard (9b: "Checkout failed with 502" opened with its breadcrumbs and backend logs) |
| C3 | Captures **logs leading up to** the crash | 5, 6 | Issue detail shows the last ≤50 log lines before the crash | ✅ backend (`npm run test:correlation`) + SDK (`npm run test:sdk`) + dashboard (9b: "This request (6)" logs with a "crash here" marker) |
| C4 | **Groups duplicates** by stack-trace fingerprinting | 4 | 1,000 events, same stack, different eventIds → **1 issue, eventCount = 1000**; same stack with shifted line numbers → still 1 issue; different function → new issue | ✅ `npm run test:grouping` |
| C5 | **Correlates errors + logs across services** by request ID | 5, 6 | demo `api` → `payments` (two processes). A crash in `payments` shows logs from **both** services with the same requestId | ✅ backend (`npm run test:correlation`) + real 2-service demo with SDK (`npm run test:sdk`: logs from api + payments under one requestId) + dashboard (9b: browser error shows api + payments logs of the same request) |
| C6 | **Alerts once per issue** | 8 | 5,000-event burst → **exactly 1** webhook alert. Resolve → same error recurs → **exactly 1** more (regression) | ✅ `npm run test:alerts` (11/11) |
| C7 | Context: **release, user, prior actions** | 6, 7, 9 | Issue/event view shows release, environment, user, and breadcrumbs (clicks, navigation, fetches, console) | ✅ Node + browser SDKs send, stored (`npm run test:sdk`, `npm run test:browser`) + dashboard (9b: release, environment, user, request ID, tags, click → navigation → console → fetch breadcrumbs) |
| C8 | **Queue-based ingestion** absorbs bursts | 3, 13 | API returns `202` without touching MongoDB; burst test: API stays responsive while worker drains the queue | 🟡 API side ✅; worker drains 1,000 in 1.8 s after last send; final measurement Phase 13 |
| C9 | **Idempotent writes** | 3, 4 | Same eventId sent 5× → **1 event, eventCount = 1** (BullMQ jobId dedupe + unique `{projectId,eventId}` index) | ✅ queue layer (5× → 1 job) + DB layer (in-batch, later batch, 2 workers racing) |
| C10 | AI summary **cites source lines** | 6, 11 | Summary contains citations that point at real stack frames with code context | ✅ `npm run test:ai` (2026-12-20, Groq): answer cites real frames [F#] with their code, incl. the crashing line; code context also in `npm run test:sdk` |
| C11 | AI summary **cites logs** | 11 | Summary cites specific correlated log lines | ✅ `npm run test:ai`: answer cites log lines [L#] that are stored lines of the same request |
| C12 | AI summary cites **similar past issues** via **vector search** | 11 | `$vectorSearch` on `issues.embedding` returns related issues; summary cites them | ✅ `npm run test:ai`: `$vectorSearch` found the resolved similar issue (similarity 0.93) and the answer cites it [I#] |
| C13 | Cites **past fixes** | 9, 11 | Resolving an issue requires a fix note (+ optional commit/PR link); a later similar issue's summary quotes that fix | ✅ fix note required (`npm run test:dashboard` + 9b Resolve dialog); `npm run test:ai`: the cited past issue carries its fix note and the suggested fix builds on it |
| C14 | **Removes personal data before any model sees it** | 10, 11 | Unit tests pass; event with email/card/token is stored redacted; the logged AI prompt contains no PII | ✅ `npm run test:pii` 20/20 (SDK + storage); `npm run test:ai`: the stored prompt sent to the model has no email/card/phone, only `[REDACTED:…]` markers |
| C15 | Dockerised | 13 | `docker compose up` starts api, worker, dashboard, mongo, redis; full demo works | ⬜ |
| C16 | *(planned extension, NOT in the resume text yet)* **AI fix agent** drafts pull requests for crashes | 12 | Planted bugs in the demo shop: clicking **"Fix the error"** on the issue page creates a **new branch** with the fix and a pull request on the demo repo; the branch's tests pass; after merging, the same request no longer crashes. Fix rate measured (e.g. "fixed 4 of 5 planted bugs") | ⬜ |

---

## 4. Phases

Each phase ends with **Done when**. Commit after each phase.

### Phase 0: Local services ✅ (MongoDB) / ⬜ (Redis)
- MongoDB 8.3 runs as a Windows service: `mongodb://127.0.0.1:27017/tracewise` ✅
- ✅ MongoDB must be a **single-node replica set** (`rs0`) for transactions (Phase 4). Admin PowerShell: add `replication: replSetName: rs0` to `mongod.cfg`, `Restart-Service MongoDB`, `rs.initiate(...)`. The worker refuses to start without it and prints these steps. (Atlas and `mongodb-atlas-local` are replica sets already.)
- Redis: `wsl --install -d Ubuntu` → `sudo apt install -y redis-server` → `sudo service redis-server start`
- **Done when:** `redis-cli ping` → `PONG`

### Phase 1: Backend skeleton ✅
- Express 5, zod-validated env (`src/config.ts`), `GET /health` with DB ping, 404 + error handler, graceful shutdown.

### Phase 2: Data models ✅
- `Project` (apiKey unique), `Issue` (unique `{projectId, fingerprint}`, status, eventCount, firstSeen/lastSeen, `resolution {note, link, resolvedAt, fixedInRelease}`, `ai` (Phase 11 analysis), embedding), `Event` (unique `{projectId, eventId}`, embedded stack frames with `inApp` + `context`, release, environment, **service**, requestId, user, tags, breadcrumbs; TTL 90 d), `LogEntry` (requestId, service, level; TTL 14 d).
- Indexes are synced at startup (`autoIndex` off, `syncIndexes()` on connect).

### Phase 3: Ingestion API + queue (C8, C9) ✅ (verified 2026-12-20)
- Verified: 401 missing/bad key, 400 bad JSON, 400 invalid payload with readable issues, fast 503 when Redis is down.
- Verified: 1 event → 202 + 1 job; same eventId ×5 → 1 job; burst of 1000 → 857 × 202 + 143 × 429 at limit 500/s, exactly 1 job per 202.
- `POST /api/v1/events` and `POST /api/v1/logs` (batch).
- Auth: `x-api-key` header → Project (cache the lookup in memory/Redis).
- Validate with **zod**; body size limit; reject bad payloads with 400.
- **Per-project rate limit** (Redis counter) → 429 when exceeded.
- Enqueue to BullMQ with **`jobId = projectId:eventId`** (BullMQ drops duplicate job IDs: first idempotency layer).
- Return **202 Accepted**. The API **never writes events to MongoDB**.
- **Done when:** a curl/Postman event returns 202 and the job is visible in Redis; a bad key → 401; bad body → 400.

### Phase 4: Worker: fingerprinting, grouping, idempotency (C4, C9) ✅ (verified 2026-12-20 on a temporary local replica set)
- `npm test`: 16/16 fingerprint unit tests. `npm run test:grouping`: 13/13 end-to-end checks (burst, 5× same id, shifted lines, different bug, regression rules, DB-level duplicates in-batch / later batch / two workers racing).
- Burst of 1,000: all stored **1.8 s after the last send** with batching (was 20.6 s with one transaction per event). Producer (rate limit 500/s) is now the bottleneck; max worker throughput measured in Phase 13 (burst test).
- Confirmed on the user's machine (replica set `rs0`): 1,671 queued jobs → **1 issue, eventCount 1,671, 1,671 events**, 0 failed, 334 events/s.
- Separate process: `npm run worker`. Concurrency configurable. Retries with exponential backoff; failed jobs kept for inspection.
- **Fingerprint** = sha256 of `exceptionType` + top 5 **in-app** frames as `function@normalizedFile` (**no line/column numbers**; file paths normalized: OS, install dir, protocol/host, query, bundler hashes). If no in-app frames: top 5 frames of any kind. If no frames at all: exceptionType + message with numbers/IDs/UUIDs replaced by placeholders.
- **Micro-batching:** jobs are collected into batches (up to `WORKER_BATCH_SIZE`=100, max wait 50 ms). **One MongoDB transaction per batch** (so a crash halfway can never store an event without counting it; and 100 events of the same bug = 1 issue update, not 100 competing ones). If a batch fails, its events are retried one by one so one bad event can't fail the others.
  1. Find the Issue on `{projectId, fingerprint}`; create it if missing (E11000 race between two workers → retry, then group into it).
  2. Skip events already stored or repeated in the batch (reported as duplicate). Insert the rest with `insertMany`. If another worker inserted the same event meanwhile → E11000 → transaction rolls back → batch retried from a fresh read.
  3. `$inc eventCount`, `$max lastSeen`, `$min firstSeen`, `$addToSet releases`.
  4. **Regression:** issue `resolved` → set `unresolved` (and flag for alert, Phase 8), unless the event comes from an older release already seen before the fix (`resolution.fixedInRelease`).
- Client timestamps in the future are clamped to the receive time.
- Tests: `npm test` (fingerprint unit tests) and `npm run test:grouping` (end-to-end: burst, 5× same id, shifted lines, different bug, regression rules).
- **Done when:** C4 and C9 acceptance checks pass (write them as a script: `npm run test:grouping`).

### Phase 5: Logs + cross-service correlation (C3, C5) ✅ backend (verified 2026-12-20); SDK side in Phase 6
- Verified: `npm run test:correlation` 14/14 (api → payments request: 5 request logs from both services in time order, unrelated request excluded; 4 recent lines from the crashing service; re-sent batch stored once; worker retry stores 0 new lines; 404 for unknown / invalid / other project's event; SDK key has no read routes).
- Each log line gets `_id = "<jobId>:<index>"` so a retried batch can't store a line twice. The API always assigns a batch UUID when the SDK sends none (job ids stay unique even if Redis is reset).
- Worker stores log batches (`insertMany`, `ordered: false`, duplicates skipped).
- `GET /api/dashboard/projects/:projectId/events/:eventId/context` returns:
  - all logs with the same `requestId` **from every service**, time-ordered;
  - plus the last N logs from the same service before the crash (for crashes with no requestId).
- **Done when:** an event with requestId X returns logs from two different `service` values.

### Phase 6: Node SDK (C1, C3, C5, C7, C10) ✅ (verified 2026-12-20: `npm run test:sdk` 24/24; `sdk` `npm test` 21/21 after the http.get fix, user-reported)
- Verified on the user's machine with 4 processes (API, worker, demo `payments`, demo `api`): real checkout api → payments, crash captured with type/message/release/environment/user, request ID carried by the api's fetch into payments, top frame `applyCoupon` in `src/checkout/coupon.ts` (relative path, in-app) with the crashing `.discount` line in its source context, breadcrumbs (incoming request + console warning), request logs from both services in time order, payments' last log before the crash, async route error captured with its request ID, same bug twice → same issue.
- First `sdk` `npm test` run: 19/21. The 2 failures were a real bug: `http.get()` sends headers in `end()` right away, so `x-request-id` was added too late. Fixed (`get` = wrapped `request` + `end()`).
Package `tracewise-sdk` in `sdk/` (TypeScript, **ESM only**: Node ≥ 22 can `require()` ESM, so a separate CJS build is not needed). No runtime dependencies.
- `init({ apiKey, endpoint, service, release, environment, root, captureConsole, propagateRequestId, exitOnFatalError, enabled, debug })`, `captureException`, `captureMessage`, `setUser`, `setTag`, `addBreadcrumb`, `logger.*` (structured logs without printing), `flush()`, `getRequestId()`, `runWithRequestId()`.
- Hooks: `uncaughtException`, `unhandledRejection` → print like Node, capture, flush (≤ 2 s), `exit(1)`. Same error object reported once (WeakMap). Flush on `beforeExit`.
- `eventId = crypto.randomUUID()` per event (same id on retries); log batches carry a `batchId` UUID.
- **Log capture:** wrap `console.log/info/warn/error/debug` (still printed) → log lines with service + requestId, sent every 2 s or per 100 lines; **logs are flushed before the event**, so the crash's logs are stored first. Each line is also a breadcrumb.
- **Request context:** `AsyncLocalStorage`. `requestHandler()` (after body parsers) takes a valid incoming `x-request-id` (`/^[\w.:-]{1,128}$/`) or creates `req_<uuid>`, echoes it in the response. `errorHandler()` (4 params) captures with the request ID, then `next(err)`.
- **Propagation (cross-service):** global `fetch` + `http/https.request/get` wrapped to add `x-request-id` (+ `syncBuiltinESMExports`), and to record fetch/http breadcrumbs (method, URL, status, duration).
- **Breadcrumbs (C7):** per request (concurrent requests never mix), last 50; global ring outside requests.
- **Source context (C10 groundwork):** in-app frames get ±5 lines as `frame.context` + `frame.contextStart` (line number of `context[0]`; backend schema + model updated). Files ≤ 1 MB, cached, first 10 in-app frames.
- **Privacy:** file paths sent **relative to the app folder** (`src/checkout/coupon.ts`), never absolute (they contain the user name); `node_modules/...` kept from `node_modules/`. Query string, hash and `user:pass@` cut from breadcrumb URLs.
- Transport: one request at a time, in order; **429 / 503 / 5xx / network error → wait `Retry-After` (cap 60 s) or backoff 1 s → 30 s with jitter, resend the same body** (max 10 tries); other 4xx → dropped with one warning per status; 10 s timeout; queue max 1000, drops oldest **logs** first; uses the original `fetch` so its own calls are not instrumented.
- PII scrubber runs **before sending** (shared module, Phase 10).
- **demo-app/**: `api` (5001) → `payments` (5002). `POST /checkout`: api logs 3 lines, calls payments; payments logs 2 lines and crashes in `applyCoupon` (`(coupon as Coupon).discount` on an expired coupon). Also `/crash/sync`, `/crash/async`, `/crash/uncaught` (process exits).
- Tests: `sdk/` `npm test` (stack parsing + paths + context, transport retry/drop/order/queue-full, propagation for fetch + http + concurrent requests + breadcrumbs). Backend `npm run test:sdk` (needs API, worker, both demo services): real checkout through both services, checks C1/C3/C5/C7/C10 fields in MongoDB.
- **Done when:** `sdk` `npm test` passes and `npm run test:sdk` passes → C1, C3, C5 ✅.

### Phase 7: Browser SDK (C2, C7) ✅ (verified 2026-12-20: `npm run test:browser` 27/27 with a real Chrome click; `sdk` typecheck + `npm test` 31/31; `npm run test:sdk` still 24/24)
- Verified: CORS preflight/simple requests on `/api/v1`, 401/400 readable by the page, dashboard + auth APIs send no CORS headers; real click → browser error with release/environment/user/click/navigation/console/fetch breadcrumbs, stack at `/app.js`, same request ID on the payments crash, context logs from api + payments.
- Bug found by the real-browser run: a leading space in `demo-app/.env`'s key → 401 for `?key=` (headers are trimmed by HTTP, URLs are not; the Node SDK hid it). Fixed: both SDKs and the API trim the key.
- Same package, browser entry **`tracewise-sdk/browser`** (`sdk/src/browser/`, own `tsconfig.json` with DOM types; the shared `transport.ts`, `url.ts`, `internal-log.ts`, `types.ts` are compiled by both configs, which proves they are Node-free). Hooks: window `error` (incl. "Script error." without an error object), `unhandledrejection`. `init({ apiKey, endpoint, release, environment, service = "browser", propagateTo = [page origin], captureConsole, enabled, debug })`, `captureException`, `captureMessage`, `setUser`, `setTag`, `addBreadcrumb`, `flush`.
- **Breadcrumbs (prior actions), last 50:** clicks (`tag#id.class` up to 3 levels, `data-testid`; **no element text**, it can hold personal data), navigation (`pushState`/`replaceState`/`popstate`, paths only), `fetch` + XHR (method, URL without query, status, duration, requestId), console.
- **Request IDs:** calls to `propagateTo` URLs (own backend only, never third parties) get a new `x-request-id: req_<uuid>`; an error within 10 s of such a call carries its request ID → the browser error opens with the backend crash + logs of the same request (browser → api → payments).
- **Sending:** `?key=` + `text/plain` JSON body = CORS "simple" request (no preflight round trip). `fetch(keepalive)` (bodies ≤ 60 KB) so sends survive page close; on `pagehide` / tab hidden, queued items go out with `navigator.sendBeacon`. Same retry rules as Node (429/503/5xx → Retry-After or backoff). Queue max 100.
- **Backend:** CORS on `/api/v1` only (`Access-Control-Allow-Origin: *`, exposes `Retry-After`, preflight 204 for header-based callers), mounted before the JSON parser so even 400s are readable; `?key=` accepted besides `x-api-key`; `text/plain` bodies parsed as JSON on `/api/v1`.
- Stack parsing for Chrome/Edge and Firefox/Safari formats; file = URL path only (no origin, no `?v=hash`); other origins, extensions and `node_modules` / `.vite/deps` are not in-app; the SDK's own frames are dropped. No source lines in the browser (needs source maps: stretch goal).
- **Demo page:** `http://localhost:5001` (served by demo `api`, SDK served from `sdk/dist` at `/tracewise/`): Checkout (payments crashes → page throws), broken cart (TypeError), coupon timeout (unhandled rejection).
- Tests: `sdk` `npm test` (browser stack formats; browser client in happy-dom: request IDs only to own backend, error with click/navigation/console/fetch breadcrumbs + request ID, no query strings, SDK's own calls not recorded, rejection, same error once, "Script error.", sendBeacon on page close). Backend `npm run test:browser`: part A CORS/text-plain/`?key=`/dashboard closed (automatic), part B real browser click → C2/C7 fields + same request ID on the payments crash + context logs from api and payments.
- **Done when:** `sdk` `npm test` and `npm run test:browser` (both parts) pass.
- *Stretch (not a resume claim):* source-map upload to un-minify browser stacks.

### Phase 8: Alerts once per issue (C6) ✅ (verified 2026-12-20 on the user's machine)
- `npm run test:alerts` 11/11: 5,000-event burst → **exactly 1 alert**; regression (200 events in the "fixed" release) → exactly 1 more, quoting the fix note; 100 more on the open issue → 0 more; webhook 500 once → retried, delivered once; 3 alert records, all `sent`.
- **Transactional outbox** (replaces the planned Redis `SET NX` lock, which could lose an alert if the worker crashed after saving the issue but before queueing the alert):
  - The `Alert` record is created **in the same transaction** as the new issue / the reopen. An issue is created once and reopened once per resolve, so there is exactly one alert each time.
  - After commit the worker queues an `alerts` job (`jobId = alert_<alertId>`, so re-queueing is ignored).
  - Alerts worker POSTs to the project's `alertWebhookUrl`, marks the record `sent` (or `skipped` when no webhook is set). Webhook errors → retry 2s/4s/8s/16s → `failed` after 5 attempts.
  - **Sweeper** every 30 s queues alerts still `pending` (covers a crash between commit and queueing).
  - Delivery is at-least-once (a crash between a successful POST and saving `sent` can resend once; Discord/Slack webhooks have no idempotency key).
- Message format picked by URL: Discord embed, Slack blocks, or plain JSON for other URLs. Contains title, culprit, project, service, release, environment, event count, first seen, link to the issue (`DASHBOARD_URL`), and for regressions the previous fix note.
- `npm run set:webhook -- "<url>"` sets the Demo App webhook and sends a test message; `POST /api/dashboard/projects/:id/alerts/test` for the Phase 9 settings button.
- **Done when:** `npm run test:alerts` passes (5,000-event burst → 1 alert; regression → 1 more; open issue keeps crashing → no more; webhook down once → retried and delivered once).

### Phase 9: Dashboard + auth (C7, C13)
**9a. Backend API** ✅ (2026-12-20: user reported typecheck + `npm run test:dashboard` + `npm run test:correlation` passing; committed)
- **Auth** (`/api/auth`): signup / login / logout / me. Passwords hashed with **scrypt** (built into Node, salted, constant-time compare; unknown emails take as long as wrong passwords). Session = **JWT (HS256, `JWT_SECRET`) in an httpOnly, SameSite=Lax cookie** (Secure in production), 7 days. **10 failed logins per email+IP → 429 for 15 min** (Redis).
- **Ownership:** projects have `ownerId`; every `/api/dashboard/projects/:projectId/...` route checks the logged-in user owns it, else **404** (not 403, so project ids can't be probed). `devOnlyUntilAuth` removed.
- Routes: projects list (open-issue counts) / create / get / PATCH (name, webhook http(s) or null) / rotate-key (old key stops at once: cache entry dropped) / alerts test; issues list (filters status/service/release/environment, title search with regex escaped, sort lastSeen/firstSeen/eventCount, paging, dropdown values); issue detail (+ latest event, alert history; embedding hidden); issue events (paged); resolve (**fix note required**, http(s) link, fixed-in release) / ignore / reopen; event detail; event context.
- Issues now also record `services` and `environments` (for the filters).
- `npm run claim:demo -- <email>` gives the pre-login "Demo App" project to an account.

**9b. Frontend** ✅ (2026-12-20: user's click-through: projects → Demo App issues list → browser error detail with breadcrumbs + api/payments logs → Resolve with fix note → Reopen. Other-account 404 is checked by `npm run test:dashboard`; the user moved on without reporting Settings / Log out / second-account screens)
- Bugs found in the click-through: (1) issues stored before 9a have no `services`/`environments` and `.lean()` skips schema defaults → the list crashed (blank page). Fixed: the API fills in empty lists (`issueView`), and an `ErrorBoundary` around every page shows "This page crashed" instead of a blank screen. (2) A reopened issue said "it came back" even when reopened by hand; it now says which (new event after the fix vs. reopened by hand).
- React 19 + Vite + TS + Tailwind 4 in **`frontend/`** (the user's Vite React-TS scaffold, kept). `react-router` for URLs. Vite dev proxy `/api` → `http://localhost:4000` (same origin: cookie works, no CORS), port 5173 = `DASHBOARD_URL` (alert links open `/projects/:id/issues/:issueId`).
- Built: login / signup (return to the page you came from), session check via `/api/auth/me`, any 401 → back to login; projects list (open-issue counts) + create (→ straight to setup); issues list (status tabs, service/release/environment dropdowns from the API, title search, sort, paging; all in the URL); issue detail (status, counts, first/last seen, resolution note, Resolve dialog with required fix note + link + fixed-in release, Ignore, Reopen; selected event: release/environment/service/platform/user/request ID/tags; stack trace with app frames + source lines and the crashing line highlighted, library frames folded; logs: "this request" across services with a crash marker + "before the crash"; breadcrumbs timeline ending in the error; events list with paging; seen-in services/releases/environments; alert history); settings (API key show/copy/rotate, Node + browser setup snippets with the real key, webhook save/remove + "Send test alert", rename); "Project not found" for projects of other accounts (backend 404).
- Pages:
  - Projects: create project, show/rotate API key, SDK snippet.
  - Project settings → Alerts: alert webhook URL (Discord/Slack) + "Send test alert" button (needed so C6 is configurable from the UI, not only .env).
  - Issues list: filter by status/service/release/environment, sort by lastSeen/eventCount, search by title.
  - Issue detail: stack trace with source context, event list, release/env/user, breadcrumbs timeline, **correlated logs timeline across services**, AI summary panel with clickable citations.
  - Actions: **Resolve (requires fix note + optional commit/PR link + fixed-in release)**, Ignore, Reopen.
- **Done when:** full click-through works logged in; another user cannot see your project (404).

### Phase 10: PII scrubbing (C14) ✅ (verified 2026-12-20: `npm run test:pii` 20/20; `npm run test:sdk` still 24/24)
- Verified: event + logs full of PII sent straight to the API (bypassing the SDK) → nothing of it in the stored event, issue title, logs or event context; source lines, stack frame, user id, request ID and cross-service correlation kept.
- `sdk` `npm test` first run 51/52: the 1 failure was the test itself. The SDK sends the source lines around the crash (lines of the test file), and the test's own `not.toContain("4242 4242")` line was among them (8 digits is correctly not a card). Fixed by building the test's PII at runtime; the same output showed the email and card in those source lines were already redacted.
- Built: **`sdk/src/scrub.ts`**, exported as **`tracewise-sdk/scrub`**. The backend depends on the SDK package (`"tracewise-sdk": "file:../sdk"`), so it is literally the same code everywhere: Node SDK (events + log batches before sending), browser SDK (events before sending), worker (`prepare()` in `process-events.ts` before fingerprinting/storage, `process-logs.ts` before storage), and the Phase 11 prompt builder. No Node-only code (compiled by the browser tsconfig too).
  - Keys: case/separator-insensitive; long names match inside a key (`accessToken`, `x-api-key`, `set-cookie`, `sessionId`), short ones only exactly (`ssn`, `cvv`, `card`, `pin`, `pwd`, `auth`: so `className`, `discard` are safe). The whole value → `[REDACTED:<key>]`, at any depth (max 10, so circular objects stop).
  - Text: `password = "…"` / `"apiKey": "…"` / `token=…` (name kept, value hidden; `token === x` in code untouched), `Bearer …`, JWT, email, card (13–19 digits starting 2–6, spaces/dashes allowed, **Luhn**), phone (`+` international or `(555) 123-4567` / `555-123-4567` shapes only, so ids and Unix timestamps are not phones), IPv4.
  - Kept on purpose: eventId, requestId, service, release, file/function/line (grouping and correlation need them). User → `{ id }` only.
  - Tests: `sdk` `npm test` (`scrub.test.ts`: every rule + false positives; `scrub-send.test.ts`: a fake server receives only scrubbed events/logs from the Node SDK). Backend `npm run test:pii`: event + logs full of PII sent **bypassing the SDK** → MongoDB, the issue title and the event context contain none of it; stack, request ID and correlation still work.
- (Spec) One shared scrubber module used by **SDK (before send)**, **worker (before storage)**, and **AI step (before prompt)**.
- Key denylist (case-insensitive, nested): password, passwd, secret, token, apiKey, authorization, cookie, set-cookie, session, ssn, card, cvv.
- Value patterns: email, phone, credit card (with Luhn check), JWT, `Bearer …`, IPv4. Replace with `[REDACTED:<type>]`.
- Applies to: message, stack frame context, log messages/attributes, breadcrumbs, user (keep only id), headers, tags.
- **Unit tests** (vitest) for every rule.
- **Done when:** tests pass; seeded PII is redacted in MongoDB and in the logged prompt.

### Phase 11: AI root-cause analysis (C10–C14) ✅ backend (verified 2026-12-20: `npm run test:ai` 18/18 on Atlas + Groq + Voyage; `npm test` 26/26); dashboard AI card ✅ (user click-through 2026-12-20: cause/evidence/fix with source chips [F#]/[L#], source view on click, similar issue, Regenerate)
- Move `MONGODB_URI` to **Atlas** (M0 free) for Vector Search; create a vector index on `issues.embedding` with `projectId` as a filter field (`npm run ai:index` creates `issue_embedding`: 1024 dims, cosine, filter `projectId`).
- On new issue: compute embedding of `exceptionType + message + top in-app frames` → store.
- Similar issues: `$vectorSearch` top 5 in the same project, prefer resolved ones with a `resolution.note`.
- Prompt built from **scrubbed** inputs only, each with an ID:
  `[F1..]` stack frames + source context, `[L1..]` correlated logs, `[I1..]` similar issues + their fix notes.
- Instruct: every claim must cite IDs; output = likely cause, evidence, suggested fix.
- **Validate citations server-side** (drop/flag any ID not in the provided sources). Store summary + cited sources on the Issue.
- Runs as a BullMQ job (on new issue + "Regenerate" button). Log the final prompt in dev to prove no PII.
- Providers: see section 2 (OpenAI-compatible LLM, default Groq; Voyage embeddings); keys only in `backend/.env`. No keys → AI is "off" and everything else works.
- Built:
  - `backend/src/ai/`: `embeddings.ts` (Voyage), `llm.ts` (`/chat/completions`, strips `<think>`), `prompt.ts` (pure: sources, system prompt, lenient JSON parse, `checkCitations`), `analyze.ts` (embed → `$vectorSearch` → prompt → model → check → save), `errors.ts` (4xx = permanent, 408/429/5xx = retry).
  - `ai` BullMQ queue: new issue → job after 5 s (logs arrive first), concurrency 1, 4 attempts with backoff. `POST /api/dashboard/projects/:id/issues/:issueId/ai` = Regenerate.
  - `Issue.ai` {status pending/done/failed/off, cause, evidence[{text, sources}], fix, confidence, cited sources, similar, droppedCitations, droppedClaims, model}; `Issue.aiPrompt` (hidden) = the exact prompt sent (C14 proof). Prompt printed in the worker terminal in development.
  - Dashboard: "AI root-cause analysis" card on the issue page; citation chips open the cited frame / log line / past issue.
  - Tests: `backend` `npm test` (prompt builder + citation check unit tests); `npm run test:ai` (needs Atlas, keys, API + worker): bug A is analysed and resolved with a fix note, a similar bug B with PII in its logs must get an answer citing frames [F#] (C10), logs [L#] (C11), bug A via vector search [I#] (C12) whose text has the fix note (C13), and a stored prompt with no PII (C14).
- Fix found while testing: if the API started while Redis was down, BullMQ kept its failed start-up forever (every event 503, `/health` 500) even after Redis came back. `src/queues.ts` now creates each API queue on first use and rebuilds it if its start-up failed; `/health` reports `redis: down` instead of crashing.
- Security note: the Atlas database user has `atlasAdmin` for now; narrow it to `readWrite` on `tracewise` (+ search index rights) before the Docker phase (13), ideally sooner.
- **Done when:** C10, C11, C12, C13, C14 checks pass on the demo.

### Phase 12: AI fix agent (C16) ⬜ next (moved before Docker by user decision 2026-12-21; needs no Docker: tests run in GitHub Actions)
- **Goal (user decision 2026-12-20):** a **"Fix the error"** button on the issue page. The agent makes the change on a **new branch** in the project's GitHub repo, opens a pull request, and the issue page tells the user to review and merge it. The agent never merges and never pushes to the main branch: the user merges.
- **Ask:** the issue page shows "Want the agent to fix this? **Fix the error**"; the new-issue alert (Phase 8 webhook) carries the same link, so the user is asked as soon as the crash is tracked. Nothing happens without the click.
- **Preview before anything is written (user decision 2026-12-20):** the click only *prepares* a fix: the worker reads the files via the GitHub API, applies the patch in memory and shows on the issue page the **diff** (red/green, per file), **why** (linked to the AI sources [F#]/[L#]), the **new test** that reproduces the crash, and **risk notes** (behaviour changes). Buttons: **Apply fix** (only now branch + commit + GitHub Actions), **Try another way** (optional hint from the user → new preview), **Cancel** (nothing on GitHub). Retries after red tests may only touch the **approved files**; needing any other file stops and asks for approval again. Every attempt (diff + test output) is kept on the issue page.
- **Flow (tests run in GitHub Actions, user decision 2026-12-20: AI-written code never runs on the user's PC, where `.env` keys live):** Apply fix → BullMQ job (`agent` queue; the preview is its own job before this) → read the cited files from the repo (GitHub API) → model writes a small patch **plus a test that reproduces the crash** → commit to a new branch `tracewise/fix-<issueId>` → the repo's GitHub Actions workflow runs all tests → agent reads the result (checks API) → red: retry with the test output, max 3 attempts → green: open a **pull request** (issue link, AI cause, what changed, test result) → the issue page shows "Fix ready on branch `tracewise/fix-…`: review and merge" with the PR link (+ optional webhook message). Still red after 3 attempts: the issue page says the agent could not fix it and why (the branch is deleted).
- **After the merge:** deploying is the repo's own job (e.g. auto-deploy on merge); Tracewise does not deploy. Tracewise then **confirms the fix in production**: no new events for the issue from the new release → "Fix confirmed"; the error comes back → reopened as a regression + alert (Phases 8–9). Tests green ≠ the whole site works: only what the tests cover is proven; the PR review and the production check are the safety nets.
- **Requirements for a connected repo:** the code on GitHub; Settings → repo, branch, **root folder** (where the app lives in the repo, e.g. `demo-app/`, so stack-trace paths like `src/checkout/promo.ts` map to repo files) and a token; a GitHub Actions workflow that runs typecheck + lint + build + tests; the SDK's `release` = the **git commit id** (or tag), so the agent reads the exact code version that crashed.
- **Where the agent learns what broke:** GitHub has only code; Tracewise supplies the error. Stack-trace file + line (at the release's commit) → the exact place in the repo; the request's logs + the AI analysis (Phase 11) → why.
- **Repo awareness (so a 27B model makes safe changes):**
  1. *Knowledge base per repo* (rebuilt only for changed files): **code map** from the TypeScript compiler (files, functions, types, imports/exports, who calls whom; no AI), **file summaries** written by the model (cached by file hash), **code search** (function-level embeddings with Voyage's code model in Atlas Vector Search; exact model name checked on Voyage's docs).
  2. *Context per fix, assembled by code:* the crashing function, its callees, **all its callers**, the types it uses, existing tests for those files, AI analysis + logs + similar past fixes, and the repo's **`TRACEWISE.md` rules file** (the user's rules for the agent).
  3. *Plan, then patch:* the model first writes a plan (cause, functions to change, affected callers, behaviour change, proving test); the plan is **checked against the code map** (functions exist, every caller handled) before any code is written; the patch must stay inside the plan.
  4. *Checks in GitHub Actions:* typecheck (catches broken callers), lint, build, all tests + the new crash-reproducing test; **caller rule** (a changed signature must update every caller); coverage of the changed code shown as a warning in the preview.
  5. *Preview shows an impact list* ("`applyPromo` is called from `charge()` and `checkout()`; both handled").
- **Approved workflow (user, 2026-12-21)**, in addition to the above:
  - *Setup check:* saving the repo settings verifies at once that the repo is readable, the token has the needed permissions and a GitHub Actions workflow exists; anything missing is named ("Token lacks 'Pull requests: write'").
  - *Branch from the current `main`:* the crash came from the release commit, but the fix branch starts from today's `main`; if the approved lines changed since, the agent stops and shows a new preview.
  - *Fix confirmed in production:* for events after the merge, Tracewise asks GitHub (compare API) whether the event's release commit contains the merge commit; releases with the fix and no new events for the issue → "Fix confirmed in production" (issue resolved, fix note saved for Phase 11); the error in a release that contains the fix → regression + alert.
  - *Statuses on the issue page:* Not started → Preparing → Preview ready → Applying → Testing (n/3) → PR ready → Merged → Confirmed in production; or Couldn't fix it / Cancelled / Needs your approval again.
  - *Failure cases:* Groq 429 → wait and retry ("waiting for the AI"); token expired or missing a permission → stop with the exact reason; plan/patch fails the safety checks 3 times → "Couldn't prepare a safe fix" + reasons; cancel during testing → branch deleted, no PR; bundled browser crash without source maps → "Can't map this stack trace to your files" (Phase 14).
- **Build steps:** 12a demo-shop repo (tests, Actions workflow, `TRACEWISE.md`, planted bugs) + GitHub connection in Settings; 12b repo knowledge base (code map, summaries, code search); 12c preview (button, plan, plan check, patch, safety checks, diff, impact list); 12d apply (branch, commit, Actions, retries, PR, status card, webhook message, production confirmation); 12e `npm run test:agent` (planted bugs + hidden tests → fix rate).
- **12a ✅ verified (2026-12-21):** the Demo Shop connection check shows 6/6 ✓ (repo readable, branch, package.json in the root folder, CI workflow, Contents: write, Pull requests: write); the shop's `SPRING20` crash reached Tracewise with release = the shop's commit id (`cf26963…`), stack `src/checkout/promo.ts:23`, the request's logs and an AI analysis citing [F1][F2][L2]; backend typecheck + `npm test`, frontend typecheck + lint, and the shop's GitHub Actions CI all green. What was built: demo shop = its own GitHub repo `Biswajeetray07/tracewise-demo-shop`, kept locally next to Error-Tracker in `../tracewise-demo-shop` (Express 5 + TS; `POST /checkout`, `POST /orders/:id/refund`; 5 planted bugs listed only in [demo-shop-bugs.md](demo-shop-bugs.md); visible tests that pass with the bugs; `.github/workflows/ci.yml` = typecheck + build + tests; `TRACEWISE.md` rules; release = git commit; SDK loaded from `TRACEWISE_SDK_DIR`). Tracewise: `SECRETS_KEY` (AES-256-GCM for stored tokens, `src/github/secrets.ts`), `Project.github` {repo, branch, rootDir, tokenEncrypted (select:false), tokenHint, check}, `PUT/DELETE /projects/:id/github` + `POST /github/check`, connection check without side effects (`src/github/connection.ts`: repo, branch, package.json in root folder, active workflow + Actions: read, and probes GitHub must reject: 422 = has Contents/Pull requests write, 403 = lacks it), Settings card "GitHub repository (AI fix agent)", unit tests `src/github/connection.test.ts`.
- **12b ✅ verified (2026-12-21):** `npm run test:knowledge` 20/20 on the Demo Shop (15 files, 5 tests, 47 symbols, 10 summaries, 33 searchable; `server.ts:37` → `app.post("/checkout") handler`; search top hits: promo → `applyPromo`, shipping → `shippingCost`, refund → `refundOrder`/`refundedAmount`; second build: 0 read, 0 summarised, 0 embedded); the Settings file list shows summaries, "used by" and tests. Voyage's free tier without a payment method allows 3 requests/min: searches embed the question once and wait on 429. What was built: worker job on a new `agent` queue (`src/agent/knowledge.ts`), started automatically when the connection check passes and by **Rebuild** in Settings. Reads the branch's latest commit through the GitHub API (tree + blobs, read-only, nothing cloned or run), app files only (root folder, no node_modules/dist/hidden folders, max 400 files of 200 KB). **Code map** (`src/agent/code-map.ts`, TypeScript 6's parser via the alias `typescript6`, since TypeScript 7 has no in-process parser API): functions, methods, classes, types, constants, route handlers named like `app.post("/checkout") handler`, imports/re-exports, every use (call/new/ref/type) → callers, callees, symbol at a stack-frame line, tests that import a file. **Summaries** by the LLM (2–4 sentences, scrubbed input, test files skipped). **Code search**: one chunk per function/type/constant, Voyage `voyage-code-4` (`CODE_EMBEDDING_MODEL`), Atlas index `code_embedding` (`npm run agent:index`, size read from a sample embedding), batched for the free tier (3 RPM, 10K TPM). **TRACEWISE.md** stored for 12c. Everything cached by git blob sha: a rebuild with no changes reads, summarises and embeds nothing. Settings shows status/progress, counts, warnings and a per-file list (summary, functions, "used by", tests). Checks: `npm test` (`src/agent/code-map.test.ts`) and `npm run test:knowledge` (real build of the Demo Shop: stack frames → functions, callers of `applyPromo`, `refundOrder → refundedAmount`, search finds promo/shipping/gateway code, second build reuses everything).
- **12c ✅ verified (2026-12-21):** `npm test` 83/83 (`src/agent/fix.test.ts` 27), `npm run test:preview` 15/15 on the SPRING20 crash (plan and code accepted on the first draft in 6 s: guard in `applyPromo` returning the total unchanged, new test in its own `describe` block, impact list shows the `/checkout` handler and the existing test, 10/10 safety checks, branch head unchanged, no `tracewise/` branches); on the issue page, "Try another way" with the note "fix it in the caller instead" was refused after 3 code drafts (no test could reach the handler), which led to the plan check below; attempt 6 shown with 10/10 checks. What was built: "Fix the error" on the issue page queues an `agent` job (`src/agent/preview.ts`): refresh the code knowledge, map the stack trace to repo functions, read the crash site, every caller, other frames and tests; **plan** (JSON) checked against the code map (files exist, functions exist, **every caller listed**, at most 3 files, new test in a test file; max 3 drafts); **patch** as FIND/REPLACE/APPEND edit blocks applied in memory (`src/agent/edits.ts`) and **10 safety checks** (`src/agent/safety.ts`: only planned files, changes inside the planned functions, existing tests unchanged, new test added (inside a describe block), new test imports the changed file, small change, no try/catch/any/disabled checks, valid syntax, callers still match, no new packages; max 3 drafts). The preview shows the cause, approach, behaviour change, why (citing the AI analysis sources), the diff with line numbers (`src/agent/diff.ts`), the new test, who uses the changed code, the safety checks, risks, warnings and the drafts the checks sent back. "Try another way" takes a note and tells the agent not to repeat the open preview's approach; Cancel/Dismiss; earlier attempts listed. Optional `AGENT_MODEL` (default: `LLM_MODEL`). **Nothing is written to GitHub** (Apply is 12d). Checks: `npm test` (`src/agent/fix.test.ts`) and `npm run test:preview` (real preview of the SPRING20 crash; branch head unchanged, no `tracewise/` branches).
- **12d-1 ✅ verified (2026-12-21, Apply):** `npm test` 89/89 (`src/agent/apply.test.ts` 6); `npm run test:apply` 19/19 on the Demo Shop: part A green on attempt 1 → PR #2 (base `main`, head `tracewise/fix-<issueId>`, exactly the 2 approved files, body links the issue) in 37 s; part B: a test that fails on purpose → attempt 1 red in step "Tests", the agent read the vitest output (`expected 2 to be 3`), repaired it, attempt 2 green → PR #3 in 74 s; PRs closed and branches deleted afterwards, `main` unchanged; the issue page showed "Fix ready on branch … review and merge" with the PR link and the attempt list. Fix found while testing: GitHub marks a run completed a few seconds before its job steps and log are available; the agent now waits for them (up to ~1 min), downloads the log without forwarding the token to the storage redirect, and stops instead of retrying blind if the reason can't be read. Also fixed: `test:apply` closed its pull requests while their own `pull_request` CI run was still going (red runs in the shop's Actions tab); it now waits for every run of the commit first. What was built: "Apply fix" on a preview (with a confirmation naming the branch and repo) queues an `apply` job (`src/agent/apply.ts`): checks that `main` still has the approved lines (else **outdated**: new preview needed), refuses while a pull request from the branch is open, commits the approved files on top of today's `main` through the Git Data API and points `tracewise/fix-<issueId>` at it (`src/agent/git-write.ts`: ref changes are refused for any branch not starting with `tracewise/`, so `main` is never written). Short `watch` jobs (every 20 s, re-queued by the worker) read the commit's GitHub Actions runs (`src/agent/ci.ts`); red: the failed step's log excerpt (scrubbed) goes to the model, which may change **only the approved files** (new files → **needs_approval**), the 10 safety checks run again, new commit, max 3 attempts, then the branch is deleted (**not_fixed**); green: pull request (cause, fix, files, new test, callers, Actions run, safety checks, review notes; `src/agent/pr-text.ts`) → **pr_ready** with the PR link on the issue page. Cancel while testing deletes the branch. Every attempt (commit, run link, failed step, test output) stays on the card. Checks: `npm test` (`src/agent/apply.test.ts`) and `npm run test:apply` (part A: green on attempt 1 → PR; part B: a test that fails on purpose → red → the agent repairs it → green on attempt 2 → PR; PRs closed and branches deleted afterwards, `main` unchanged).
- **12d-2 ✅ verified (2026-12-21, after the pull request). Part A: `npm run test:confirm` 16/16 on the real merged bug-2 fix, PR #5: merge seen, merge commit `c5ddf4d` saved, branch deleted, the shop's logs carried release `c5ddf4d`, GitHub compare: contains the fix, confirmed after 3 min without the crash, issue resolved with the PR link and "fixed in release"; part B ✅ `npm run test:confirm -- --came-back` 9/9: PR #5 reverted on GitHub (PR #6), the SUMMER10 crash from release `c5e4b94` (contains the merge commit) reopened the issue with one regression alert and the fix was marked regressed, no second alert; this also restored planted bug 2 for 12e; SDK, backend (`npm test` 99/99) and frontend typecheck/tests/lint clean):** the alert for a new issue (Discord, Slack, JSON) links to the fix agent on the issue page (`#fix`, only when the repo is connected and AI is on; nothing starts until the user clicks there). The SDK now puts the release on **log lines** too, and every release seen in events or logs is recorded (`src/models/release.ts`, first/last seen): a release with a working fix sends no crashes, but its logs show it is running. A fix tracker in the worker (`src/agent/track.ts`, every 60 s): **pr_ready → merged** (merge commit saved, the agent's branch deleted) or **closed**; for a merged fix, each release seen since the merge is compared with the merge commit through GitHub's compare API (cached on the fix); a release with the fix that runs `FIX_CONFIRM_MINUTES` (default 30) without this error → **confirmed**: "Fix confirmed in production", the issue is resolved with the PR as the fix and that release as "fixed in release"; this error from a release that contains the fix → **regressed** (the issue's regression alert, or a new `fix_failed` alert if the issue was still open). Crashes from releases without the fix (old servers) never count against it (`src/agent/production.ts`). The card shows merged / confirmed / came back / closed, with the releases seen. Checks: `npm test` (`src/agent/production.test.ts`), `npm run test:confirm` (real merged fix of bug 2: merge seen, branch deleted, shop release recorded from its logs, compare says it has the fix, confirmed after the quiet period, issue resolved with the PR link), `npm run test:confirm -- --came-back` (the fix reverted on GitHub: the crash in a release that contains the merge commit reopens the issue and marks the fix regressed, one alert).
- **Model:** Qwen on Groq (section 2). Free-tier tokens per minute are the main limit: send only the cited files (or the functions around the cited lines), and let the worker wait on 429.
- **Repo setting:** each project gets a GitHub repo + token in its Settings page (token stored encrypted, never shown again, like the SDK key rules).
- **Safety:** a dedicated **demo repo** on GitHub (the demo shop, with tests), not the Tracewise repo; access by a fine-grained token limited to that one repo (contents, pull requests: read/write; actions/checks: read); the demo repo has a GitHub Actions workflow that runs `npm test`; patch limited to files in the cited stack frames and a max size; the same PII scrubbing as Phase 11 before anything reaches the model; secrets never in the prompt.
- **Test (`npm run test:agent`):** plant N known bugs in the demo shop (missing null check, wrong property, missing await, ...), crash each, run the agent, count PRs whose tests pass **and** that pass a **hidden test** the agent never sees (so a fix that only fools the visible tests does not count). Record the fix rate; that number (and only that) may go on the resume.
- **Done when:** C16 passes with a measured fix rate; then add one honest line to the resume text (section 1).

### Phase 13: Docker + proof (C8, C15) ⬜ (last phase, after the fix agent)
- Note: the backend image needs the `sdk/` folder too (backend depends on `tracewise-sdk` for the scrubber, Phase 10): build it from the repo root and run `npm run build` in `sdk/` first.
- Dockerfiles: api, worker, dashboard. `docker-compose.yml`: api, worker, dashboard, redis, mongo (`mongodb/mongodb-atlas-local` for local vector search).
- **Burst test script:** send N events (e.g. 10,000, same stack, unique eventIds) + resend a subset with the same eventIds. Record: ingest rate, API p95 latency, queue drain time, issue count, eventCount, duplicates, alerts sent.
- README: architecture diagram, setup, SDK usage, screenshots/GIF, **measured** numbers.
- **Done when:** C15 passes; numbers recorded in README and added to the resume Impact line.

### Phase 14: Ready for other websites (optional, after 12 and 13) ⬜
Tracewise = a **platform with a drop-in SDK** (not a plugin): only the SDK goes inside a website; the platform runs separately. Any JS/TS website can use it once these exist:
- **Publish the SDK** on npm (`npm install tracewise-sdk`) + a `<script>` build for plain HTML sites.
- **Source maps:** Node apps run with `--enable-source-maps` (stack traces show `.ts` files and lines); bundled browser apps upload their source maps after each build (small CLI) and Tracewise maps `index-a1b2.js:1:48213` back to `src/...tsx:42` (needed for readable traces, the AI and the agent).
- **Deploy Tracewise publicly** (live demo link): Atlas is already in the cloud; API, worker, dashboard and Redis on a host (free options checked when we get there). A deployed website can't send errors to `localhost`.
- **Real-time view (user decision 2026-12-21):** errors already arrive in ~1–2 s and alerts are instant; what's missing is the dashboard updating by itself:
  - **Live updates (SSE):** the worker publishes "issue created / event count changed / AI done" to Redis pub/sub; the API streams them to the open dashboard with Server-Sent Events (per project, login required); the issues list and issue page update without a refresh. (Moved here from the backlog.)
  - **Live feed page:** a "Live" tab per project: errors and log lines as they arrive (pause / filter by service and level).
  - **Uptime checks (optional):** Tracewise requests the site's URL every minute and alerts when it is down or slow. Works without the SDK but only sees up/down, not errors.
- **Two connections, two jobs:** the **SDK** in the website's code sends the errors and logs (needed for everything); the **GitHub repo** in Settings gives the agent the code (needed only for fixes). GitHub alone gives Tracewise no errors.
- No resume claim from this phase until its own check passes.

---

## 5. Later (backlog, decided 2026-12-20)

**Not part of the locked scope and not resume claims.** Build only after Phases 0–13 are done, and only add one to the resume once it has its own passing check.

| Extra | What it shows | Notes |
|---|---|---|
| Events-over-time chart | Bar chart on issue detail + small trend line per row in the issues list; spikes after a deploy stand out | Aggregate events by hour/day (`$group` on `timestamp`) |
| Users affected | Count of distinct users per issue | Count distinct `user.id` per issue; keep it bounded (don't store an unbounded array on the issue) |
| Overview page | New issues today, total events, top 5 noisiest issues, errors by release | Aggregation endpoints + one dashboard page |
| Allowed origins per project | Browser keys only accepted from the project's own sites | Check `Origin` against a per-project list on `/api/v1` (today: any origin, capped by the rate limit) |

---

## 6. Rules

1. No claim on the resume without its acceptance check passing.
2. No numbers on the resume unless measured (burst test: Phase 13; fix rate: Phase 12).
3. Don't switch away from the locked decisions (section 2) without updating this file.
4. Update the status table (section 3) at the end of every phase.
5. Order (user decision 2026-12-21): Phase 12 = fix agent, then Phase 13 = Docker + burst test (C8, C15: needed for the current resume text, so it must still be done), then optional Phase 14. C16 is not on the resume until its check passes.
