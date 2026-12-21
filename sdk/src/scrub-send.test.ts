import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Tracewise from "./index.js";

// A fake Tracewise server that records every body the SDK sends: this proves
// personal data is removed BEFORE it leaves the app, not only on the server.
const received: { path: string; body: string }[] = [];

// The SDK also sends the SOURCE LINES around the crash, i.e. lines of this
// file. So the personal data is built at runtime and never written literally
// here: otherwise `expect(...).not.toContain("<card>")` would itself appear in
// the sent source lines and the test would find what it is looking for.
const EMAIL = ["bob", "example.com"].join("@");
const CARD = Array(4).fill("4242").join(" ");
const TOKEN = ["abc", "123"].join("");
let server: Server;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      received.push({ path: req.url ?? "", body });
      res.writeHead(202, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  Tracewise.init({
    apiKey: "tw_scrub_test",
    endpoint: `http://127.0.0.1:${port}`,
    service: "api",
    release: "api@2.0.0",
    captureConsole: false,
    propagateRequestId: false,
    exitOnFatalError: false,
  });
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("Node SDK sends scrubbed data", () => {
  it("removes PII from events and logs before sending", async () => {
    Tracewise.setUser({ id: "user_42", email: EMAIL });
    Tracewise.logger.info(`Receipt sent to ${EMAIL}`, { token: TOKEN, orderId: 991 });
    Tracewise.addBreadcrumb({ message: `Charging card ${CARD}` });
    Tracewise.captureException(new Error(`Payment failed for ${EMAIL}`));
    expect(await Tracewise.flush(3000)).toBe(true);

    const everything = received.map((r) => r.body).join("\n");
    expect(everything).not.toContain(EMAIL);
    expect(everything).not.toContain(CARD);
    expect(everything).not.toContain(TOKEN);

    const event = JSON.parse(received.find((r) => r.path.startsWith("/api/v1/events"))?.body ?? "{}");
    expect(event.exception.message).toBe("Payment failed for [REDACTED:email]");
    expect(event.user).toEqual({ id: "user_42" });

    const logs = JSON.parse(received.find((r) => r.path.startsWith("/api/v1/logs"))?.body ?? "{}");
    expect(logs.logs[0]).toMatchObject({
      message: "Receipt sent to [REDACTED:email]",
      // Logs carry the release too: a release that never crashes is still seen running
      release: "api@2.0.0",
      attributes: { token: "[REDACTED:token]", orderId: 991 },
    });
  });
});
