# Tracewise

**Error tracking and log correlation with AI root-cause analysis.**

Tracewise catches every crash together with the logs that led to it, groups a thousand duplicates into one issue, alerts you once, and uses AI to explain the likely cause, citing the code, logs and past fixes it is based on. From the issue page, an AI agent can also draft the fix as a pull request.

**Tech:** TypeScript, Node.js 24, Express 5, MongoDB (Mongoose, Atlas Vector Search), Redis + BullMQ, React + Vite + Tailwind, Docker

![Issue page with the AI root-cause analysis](docs/images/issue-page.png)

## Measured results

| What | Result | How it was measured |
|---|---|---|
| Burst of 10,000 crashes | **820 events/s accepted, API p95 102 ms**; 1,633 events queued at the end of the burst, drained in 2.0 s; the API stayed responsive throughout | `npm run test:burst`, 50 parallel clients, whole stack in Docker on one laptop |
| Duplicates and retries | 10,000 events → **1 issue, 1 alert**; 1,000 events re-sent with the same IDs → **0 duplicates** | same test |
| Rate limiting | With the normal limit (500/s per project), 669 requests got `429`, the clients waited and re-sent, **none lost** | same test |
| AI fix agent | **Fixed 4 of 5 planted bugs**: pull request with green CI **and** every hidden test passing (tests the agent never sees) | `npm run test:agent`, Groq `qwen/qwen3.8-27b` |

## What it does

- **Drop-in SDK** for Node and browser apps: uncaught crashes, the last log lines before them, release, user, and breadcrumbs (clicks, navigation, fetches, console).
- **Groups duplicates** by stack-trace fingerprinting: the same bug stays one issue even when line numbers shift.
- **Correlates across services** by request ID: a crash in `payments` shows the logs of `api` and `payments` for that same request.
- **Alerts once per issue** (Discord, Slack or any webhook), plus once more if a resolved issue comes back (regression).
- **AI root-cause summaries** that cite their sources: `[F1]` stack frames with code, `[L2]` log lines, `[I1]` similar past issues found with vector search, and the fix notes of those issues.
- **Removes personal data** (emails, cards, phone numbers, tokens, IPs) in the SDK and again on the server, before anything is stored or shown to a model.
- **AI fix agent:** "Fix the error" prepares a fix you can review first (diff, new test, safety checks). "Apply" commits it to a `tracewise/` branch, runs the repo's GitHub Actions (up to 3 attempts), and opens a pull request. The agent never merges: you do. After the merge, Tracewise watches the new release in production and marks the fix confirmed, or reopens the issue if the crash comes back.

## Architecture

```mermaid
flowchart LR
  subgraph Apps["Your apps"]
    N["Node service<br/>+ SDK"]
    B["Browser app<br/>+ SDK"]
  end
  N -- "events, logs" --> API
  B -- "events, logs" --> API
  API["API<br/>Express"] -- "202, then queue" --> R[("Redis<br/>BullMQ queues")]
  R --> W["Worker"]
  W -- "transactions" --> M[("MongoDB<br/>+ Vector Search")]
  W -- "alerts" --> H["Webhook<br/>Discord / Slack"]
  W -- "prompt without personal data" --> L["LLM<br/>(OpenAI-compatible)"]
  W -- "embeddings" --> V["Voyage AI"]
  W -- "branch, commit, PR" --> G["GitHub"]
  D["Dashboard<br/>React"] -- "/api" --> API
  API --> M
```

- The **API** only validates, rate-limits and queues: it answers `202` without touching MongoDB, so a burst never blocks it.
- The **worker** writes events in batches, each in one MongoDB transaction. A unique `{projectId, eventId}` index plus BullMQ job IDs make retries harmless (idempotent writes).
- **Alerts, AI analysis and the fix agent** run as their own queue jobs, so a slow model or a GitHub call never delays ingestion.

## Quick start (Docker)

You need Docker Desktop.

```bash
git clone <this repo> && cd Error-Tracker
cp backend/.env.example backend/.env
```

In `backend/.env`, set `JWT_SECRET` (the file shows how to generate one). The AI keys are optional: leave them empty to run without AI. Then:

```bash
docker compose up -d --build
docker compose exec api npm run seed     # creates a "Demo App" project and prints its API key
```

- Dashboard: **http://localhost:8080** (sign up: a 6-digit code is emailed, so set `MAIL_USER` and `MAIL_PASS` in `backend/.env` first, see `.env.example`; then `docker compose exec api npm run claim:demo -- <your email>` to see the demo project)
- API for the SDKs: **http://localhost:4000**

The stack runs five containers: `api`, `worker`, `dashboard` (nginx), `mongo` (MongoDB Atlas Local, with Vector Search) and `redis`. With the AI keys set, run `docker compose exec api npm run ai:index` once to create the vector index.

## Using the SDK

The SDK lives in [`sdk/`](sdk) (not on npm yet: install it from this folder, e.g. `npm install ../Error-Tracker/sdk`).

**Node (Express):**

```ts
import express from "express";
import Tracewise from "tracewise-sdk";

Tracewise.init({
  apiKey: process.env.TRACEWISE_API_KEY,
  endpoint: "http://localhost:4000",
  service: "api",            // name of this service
  release: "my-app@1.0.0",   // version of this code
});

const app = express();
app.use(express.json());
app.use(Tracewise.requestHandler()); // request IDs across services
// ... your routes ...
app.use(Tracewise.errorHandler());   // report route errors

Tracewise.logger.info("Order paid", { orderId: 991 }); // logs shown next to the crash
```

**Browser:**

```ts
import Tracewise from "tracewise-sdk/browser";

Tracewise.init({
  apiKey: "<project key>",
  endpoint: "http://localhost:4000",
  release: "my-web@1.0.0",
  propagateTo: [window.location.origin], // links browser errors to backend logs
});
```

## AI setup (optional)

Any OpenAI-compatible chat API works, set in `backend/.env`:

| Setting | Used for |
|---|---|
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | Root-cause summaries and the fix agent (default: Groq's free tier) |
| `VOYAGE_API_KEY` | Embeddings for similar-issue search and code search |
| `GITHUB_APP_*` (4 values) | "Connect with GitHub" for the fix agent: see [docs/github-app.md](docs/github-app.md) |

## Running without Docker

You need Node 24, Redis, and MongoDB running as a replica set (MongoDB Atlas works).

```bash
cd sdk && npm install && npm run build && cd ..
cd backend && npm install && npm run dev      # terminal 1: API on :4000
cd backend && npm run worker                  # terminal 2: worker
cd frontend && npm install && npm run dev     # terminal 3: dashboard on :5173
```

In `backend/.env`, set `MONGODB_URI` and `REDIS_URL` to your own servers.

## Tests

| Command (in `backend/`) | Checks |
|---|---|
| `npm test` | Unit tests (fingerprinting, prompts, fix-agent safety checks, ...) |
| `npm run test:grouping` | 1,000 events → 1 issue; idempotent writes, also with 2 workers racing |
| `npm run test:correlation` | Logs from two services joined by request ID |
| `npm run test:alerts` | 5,000-event burst → exactly 1 alert; regression → 1 more |
| `npm run test:pii` | Personal data removed from everything stored |
| `npm run test:ai` | AI answer cites real frames, logs and the similar past issue; no personal data in the prompt |
| `npm run test:burst` | The burst numbers above |
| `npm run test:agent` | The fix rate above (needs the demo shop repo) |

In Docker, run them inside the containers, e.g. `docker compose exec api npm run test:grouping`.

## Project layout

```
backend/    API + worker (Express, BullMQ, Mongoose), test scripts
frontend/   dashboard (React, Vite, Tailwind)
sdk/        Node + browser SDK (TypeScript)
demo-app/   two small services (api -> payments) with a real bug, for demos
docs/       ROADMAP.md: every claim above and the check that proves it
```

## License

MIT
