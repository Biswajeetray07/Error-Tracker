// Sends fake error events to the running API, like the SDK will.
//
//   npm run send:event                 -> 1 event
//   npm run send:event -- 1000         -> 1000 events, same stack, different eventIds
//   npm run send:event -- 5 --same-id  -> the SAME event 5 times (idempotency test)
//
// Uses the "Demo App" project's API key (create it with: npm run seed).
import { randomUUID } from "node:crypto";
import { config } from "../src/config.js";
import { connectDB, disconnectDB } from "../src/db.js";
import { ProjectModel } from "../src/models/index.js";

const count = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 1);
const sameId = process.argv.includes("--same-id");
const endpoint = `http://localhost:${config.PORT}/api/v1/events`;

function makeEvent(eventId: string) {
  return {
    eventId,
    timestamp: new Date().toISOString(),
    platform: "node",
    exception: {
      type: "TypeError",
      message: "Cannot read properties of undefined (reading 'discount')",
    },
    stacktrace: [
      { function: "applyCoupon", file: "/app/src/checkout.ts", line: 42, column: 18, inApp: true },
      { function: "handleCheckout", file: "/app/src/routes/orders.ts", line: 17, column: 5, inApp: true },
      { function: "Layer.handle", file: "/app/node_modules/express/lib/router/layer.js", line: 95, column: 5, inApp: false },
    ],
    release: "shop@1.4.2",
    environment: "development",
    service: "api",
    requestId: randomUUID(),
    user: { id: "user_123" },
  };
}

async function main() {
  await connectDB();
  const project = await ProjectModel.findOne({ name: "Demo App" }).lean();
  await disconnectDB();
  if (!project) throw new Error("No Demo App project. Run: npm run seed");

  const fixedId = randomUUID();
  const statuses: Record<number, number> = {};
  const started = Date.now();

  // Send in parallel chunks of 50 to simulate a burst.
  for (let i = 0; i < count; i += 50) {
    const batch = Array.from({ length: Math.min(50, count - i) }, () =>
      fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": project.apiKey },
        body: JSON.stringify(makeEvent(sameId ? fixedId : randomUUID())),
      }).then((r) => {
        statuses[r.status] = (statuses[r.status] ?? 0) + 1;
      }),
    );
    await Promise.all(batch);
  }

  const ms = Date.now() - started;
  console.log(`Sent ${count} event(s)${sameId ? " with the SAME eventId" : ""} in ${ms} ms`);
  console.log("Responses by HTTP status:", statuses);
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exitCode = 1;
});
