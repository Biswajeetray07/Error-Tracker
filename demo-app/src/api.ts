// "api" service (port 5001): the public entry point. POST /checkout calls the
// payments service, which crashes. The SDK passes the request ID along, so
// Tracewise can show the logs of BOTH services for that one request.
import express from "express";
import Tracewise from "tracewise-sdk";
import { startTracewise } from "./tracewise.js";

startTracewise("api");

const PORT = Number(process.env["API_PORT"] ?? 5001);
const PAYMENTS_URL = process.env["PAYMENTS_URL"] ?? "http://localhost:5002";
const app = express();

app.use(express.json());
app.use(Tracewise.requestHandler());

app.get("/", (_req, res) => {
  res.type("text").send(
    [
      "Tracewise demo api. Try:",
      "  POST /checkout        api -> payments, payments crashes (cross-service)",
      "  GET  /crash/sync      error thrown in a route",
      "  GET  /crash/async     error in an async route",
      "  GET  /crash/uncaught  uncaught exception: reported, then this process exits",
    ].join("\n"),
  );
});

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
