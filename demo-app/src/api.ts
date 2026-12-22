// "api" service (port 5001): the public entry point. POST /checkout calls the
// payments service, which crashes. The SDK passes the request ID along, so
// Tracewise can show the logs of BOTH services for that one request.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import Tracewise from "tracewise-sdk";
import { startTracewise } from "./tracewise.js";

startTracewise("api");

const PORT = Number(process.env["API_PORT"] ?? 5001);
const PAYMENTS_URL = process.env["PAYMENTS_URL"] ?? "http://localhost:5002";
const app = express();

app.use(express.json());
app.use(Tracewise.requestHandler());

// --- The demo web page (browser SDK) -------------------------------------------
// Page: http://localhost:5001. It sends its errors to Tracewise (another
// origin, port 4000), which is what the CORS setup on /api/v1 is for.
const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
// sdk/dist (resolved through the installed package, so it is the built SDK)
const sdkDist = path.dirname(path.dirname(fileURLToPath(import.meta.resolve("tracewise-sdk/browser"))));
const pageTemplate = readFileSync(path.join(publicDir, "index.html"), "utf8");
if (!process.env["TRACEWISE_BROWSER_KEY"]) {
  console.warn("TRACEWISE_BROWSER_KEY is missing in .env: the demo page cannot send its errors (backend: npm run seed prints it).");
}

app.get(["/", "/cart"], (_req, res) => {
  // The page gets the BROWSER key (public). The server key stays in this process: a page
  // sending it would be refused (403), since a key in a page is visible to everyone.
  const config = {
    apiKey: process.env["TRACEWISE_BROWSER_KEY"],
    endpoint: process.env["TRACEWISE_ENDPOINT"] ?? "http://localhost:4000",
    release: process.env["WEB_RELEASE"] ?? "shop-web@1.0.0",
  };
  // "<" escaped so a value can never close the <script> tag
  res.type("html").send(pageTemplate.replace("__TRACEWISE_CONFIG__", JSON.stringify(config).replace(/</g, "\\u003c")));
});
app.use("/tracewise", express.static(sdkDist));
app.use(express.static(publicDir, { index: false }));

// Backend-only crash routes (no page needed):
//   GET /crash/sync      error thrown in a route
//   GET /crash/async     error in an async route
//   GET /crash/uncaught  uncaught exception: reported, then this process exits

app.post("/checkout", async (req, res) => {
  const userId = req.body?.userId ?? "user_42";
  console.log("POST /checkout received");
  console.log("Cart 991 has 3 items");
  console.log("Calling payments service");

  const payment = await fetch(`${PAYMENTS_URL}/charge`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ orderId: 991, amount: 100, userId }),
  });

  if (!payment.ok) {
    console.error(`Payments failed with ${payment.status}`);
    res.status(502).json({ error: "Payment failed", requestId: res.getHeader("x-request-id") });
    return;
  }
  res.json(await payment.json());
});

app.get("/crash/sync", () => {
  JSON.parse("{ not json");
});

app.get("/crash/async", async (_req, res) => {
  await new Promise((r) => setTimeout(r, 10));
  const pageSize = -1;
  res.json(new Array(pageSize)); // RangeError: Invalid array length
});

app.get("/crash/uncaught", (_req, res) => {
  setTimeout(() => {
    throw new Error("Nightly report job crashed");
  }, 50);
  res.send("The api process will crash in 50 ms (and Tracewise will report it). Restart it with: npm run api\n");
});

app.use(Tracewise.errorHandler());
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(500).json({ error: err.message, requestId: res.getHeader("x-request-id") });
});

app.listen(PORT, () => console.log(`api service on http://localhost:${PORT}`));
