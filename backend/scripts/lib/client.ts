// Tiny HTTP client for test scripts: remembers the login cookie like a browser.
import { config } from "../../src/config.js";

export const BASE_URL = `http://localhost:${config.PORT}`;

export type ApiResponse = { status: number; body: any; headers: Headers }; // eslint-disable-line @typescript-eslint/no-explicit-any

export class SessionClient {
  private cookie = "";

  async request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<ApiResponse> {
    const res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    for (const setCookie of res.headers.getSetCookie()) {
      const pair = setCookie.split(";")[0] ?? "";
      if (pair.startsWith("tw_session=")) this.cookie = pair === "tw_session=" ? "" : pair;
    }

    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { status: res.status, body: parsed, headers: res.headers };
  }

  get = (path: string) => this.request("GET", path);
  post = (path: string, body: unknown = {}) => this.request("POST", path, body);
  patch = (path: string, body: unknown) => this.request("PATCH", path, body);
}

/** POST to the ingestion API like the SDK will: on 429/503 wait for Retry-After and resend. */
export async function sdkSend(path: string, apiKey: string, body: object): Promise<number> {
  let last = "";
  for (let attempt = 0; attempt < 30; attempt++) {
    const res = await fetch(`${BASE_URL}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify(body),
    });
    if (res.status === 429 || res.status === 503) {
      last = `${res.status} ${await res.text()}`;
      // 503 = the API can't reach Redis: say so once, then keep retrying
      if (res.status === 503 && attempt === 0) console.log("  API answered 503 (is Redis running in WSL?), retrying...");
      await new Promise((r) => setTimeout(r, Number(res.headers.get("retry-after") ?? 1) * 1000));
      continue;
    }
    return res.status;
  }
  throw new Error(
    `Gave up after 30 retries. Last answer: ${last}.` +
      (last.startsWith("503") ? " The API cannot reach Redis: start it in WSL, check the API terminal for Redis errors." : ""),
  );
}

export async function waitUntil(what: string, condition: () => Promise<boolean> | boolean, timeoutMs = 60_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await condition()) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${what}. Are the API and worker running?`);
}

/** Collects PASS/FAIL lines and prints them at the end. */
export class Checks {
  private results: { name: string; expected: unknown; actual: unknown }[] = [];

  check(name: string, expected: unknown, actual: unknown) {
    this.results.push({ name, expected, actual });
  }

  /** Prints the results; returns the number of failures. */
  report(): number {
    let failed = 0;
    for (const r of this.results) {
      const ok = r.expected === r.actual;
      if (!ok) failed++;
      console.log(`${ok ? "PASS" : "FAIL"}  ${r.name}: expected ${JSON.stringify(r.expected)}, got ${JSON.stringify(r.actual)}`);
    }
    console.log(failed ? `\n${failed} check(s) FAILED` : `\nAll ${this.results.length} checks passed`);
    return failed;
  }
}
