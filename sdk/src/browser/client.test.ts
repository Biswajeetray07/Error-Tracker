// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from "vitest";

// A fake page at http://shop.test (see vitest.config.ts). fetch is replaced
// BEFORE the SDK loads, so we can see exactly what it sends to Tracewise and
// what the page's own calls look like.
const ENDPOINT = "http://tracewise.test";
const SHOP = "http://shop.test";

const toTracewise: { url: string; init: RequestInit | undefined }[] = [];
const appCalls: { url: string; headers: Headers }[] = [];
let holdNextSend = false;
let releaseHeld: (() => void) | undefined;

vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith(ENDPOINT)) {
    toTracewise.push({ url, init });
    if (holdNextSend) {
      holdNextSend = false;
      await new Promise<void>((resolve) => (releaseHeld = resolve));
    }
    return new Response("{}", { status: 202 });
  }
  appCalls.push({ url, headers: new Headers(init?.headers) });
  return new Response("{}", { status: url.includes("/checkout") ? 502 : 200 });
});

const { default: Tracewise } = await import("./index.js");

type SentEvent = {
  platform: string;
  exception: { type: string; message: string };
  stacktrace: unknown[];
  service: string;
  release: string;
  environment: string;
  requestId?: string;
  user?: { id?: string };
  tags: Record<string, string>;
  breadcrumbs: { category: string; message?: string; level?: string; data?: Record<string, unknown> }[];
};

function lastEvent(): SentEvent {
  const last = toTracewise[toTracewise.length - 1];
  return JSON.parse(String(last?.init?.body)) as SentEvent;
}

beforeAll(() => {
  Tracewise.init({
    apiKey: "tw_browser_test",
    endpoint: ENDPOINT,
    release: "shop-web@1.0.0",
    environment: "test",
    service: "web",
    propagateTo: [SHOP],
  });
  Tracewise.setUser({ id: "user_web" });
});

describe("browser SDK", () => {
  it("adds x-request-id to calls to our backend only", async () => {
    await fetch(`${SHOP}/api/cart`);
    await fetch("http://cdn.other.test/lib.js");
    expect(appCalls[0]?.headers.get("x-request-id")).toMatch(/^req_[0-9a-f-]{36}$/);
    expect(appCalls[1]?.headers.get("x-request-id")).toBeNull();
  });

  it("reports an uncaught error with the user's prior actions", async () => {
    document.body.innerHTML = `<div class="cart"><button id="checkout" class="btn primary">Pay</button></div>`;
    (document.getElementById("checkout") as HTMLElement).click();
    history.pushState({}, "", "/cart?coupon=SECRET");
    console.warn("Coupon lookup returned nothing");
    await fetch(`${SHOP}/checkout?card=4242`, { method: "POST" });
    const checkoutRequestId = appCalls[appCalls.length - 1]?.headers.get("x-request-id");

    const error = new TypeError("Cannot read properties of undefined (reading 'total')");
    window.dispatchEvent(Object.assign(new Event("error"), { error, message: error.message }));
    expect(await Tracewise.flush(2000)).toBe(true);

    const sent = toTracewise[toTracewise.length - 1]!;
    expect(sent.url).toBe(`${ENDPOINT}/api/v1/events?key=tw_browser_test`);
    expect(new Headers(sent.init?.headers).get("content-type")).toBe("text/plain;charset=UTF-8");
    expect(new Headers(sent.init?.headers).get("x-api-key")).toBeNull(); // no header -> no CORS preflight
    expect(sent.init?.keepalive).toBe(true);

    const event = lastEvent();
    expect(event).toMatchObject({
      platform: "browser",
      exception: { type: "TypeError", message: error.message },
      service: "web",
      release: "shop-web@1.0.0",
      environment: "test",
      user: { id: "user_web" },
      tags: { handled: "no", mechanism: "onerror" },
    });
    expect(event.tags["page"]).not.toContain("SECRET"); // page path only, no query
    expect(Array.isArray(event.stacktrace)).toBe(true);

    // Linked to the backend call that failed just before
    expect(event.requestId).toBe(checkoutRequestId);

    const crumbs = event.breadcrumbs;
    expect(crumbs.find((b) => b.category === "ui.click")?.message).toBe("button#checkout.btn.primary");
    expect(crumbs.find((b) => b.category === "navigation")?.message).toMatch(/→ \/cart$/);
    expect(crumbs.find((b) => b.category === "console")).toMatchObject({ level: "warn", message: "Coupon lookup returned nothing" });
    const checkoutCrumb = crumbs.find((b) => b.category === "fetch" && b.message?.startsWith("POST"));
    expect(checkoutCrumb).toMatchObject({ message: `POST ${SHOP}/checkout → 502`, level: "error" });
    expect(checkoutCrumb?.data?.["requestId"]).toBe(checkoutRequestId);

    // Privacy: no query strings, and the SDK's own calls are not breadcrumbs
    const all = JSON.stringify(crumbs);
    expect(all).not.toContain("SECRET");
    expect(all).not.toContain("4242");
    expect(all).not.toContain("tracewise.test");
  });

  it("reports unhandled promise rejections", async () => {
    window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: new Error("Coupon service timed out") }));
    await Tracewise.flush(2000);
    expect(lastEvent()).toMatchObject({
      exception: { type: "Error", message: "Coupon service timed out" },
      tags: { mechanism: "unhandledrejection" },
    });
  });

  it("reports the same error object only once", async () => {
    const before = toTracewise.length;
    const error = new Error("twice");
    Tracewise.captureException(error);
    Tracewise.captureException(error);
    await Tracewise.flush(2000);
    expect(toTracewise.length - before).toBe(1);
  });

  it('reports "Script error." events that have no error object', async () => {
    window.dispatchEvent(Object.assign(new Event("error"), { message: "Script error.", filename: "", lineno: 0, colno: 0 }));
    await Tracewise.flush(2000);
    expect(lastEvent().exception).toEqual({ type: "Error", message: "Script error." });
  });

  it("hands queued events to sendBeacon when the page closes", async () => {
    const beacon = vi.fn((_url: string, _body: Blob) => true);
    Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true });

    holdNextSend = true; // the first send stays in flight, so the second one waits in the queue
    Tracewise.captureMessage("first");
    Tracewise.captureMessage("second");
    window.dispatchEvent(new Event("pagehide"));

    expect(beacon).toHaveBeenCalledTimes(1);
    expect(beacon.mock.calls[0]?.[0]).toBe(`${ENDPOINT}/api/v1/events?key=tw_browser_test`);
    const body = JSON.parse(await (beacon.mock.calls[0]?.[1] as Blob).text()) as SentEvent;
    expect(body.exception.message).toBe("second");

    releaseHeld?.();
    expect(await Tracewise.flush(2000)).toBe(true);
  });
});
