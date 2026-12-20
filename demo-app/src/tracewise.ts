import dotenv from "dotenv";
import Tracewise from "tracewise-sdk";

/** Load .env and start the SDK. Each service calls this first, with its own name. */
export function startTracewise(service: string) {
  dotenv.config({ quiet: true });

  const apiKey = process.env["TRACEWISE_API_KEY"];
  if (!apiKey) {
    console.error('TRACEWISE_API_KEY is missing. Copy .env.example to .env and put the "Demo App" key in it (backend: npm run seed).');
    process.exit(1);
  }

  Tracewise.init({
    apiKey,
    endpoint: process.env["TRACEWISE_ENDPOINT"] ?? "http://localhost:4000",
    service,
    release: process.env["RELEASE"] ?? "shop@1.0.0",
    environment: "development",
    debug: process.env["TRACEWISE_DEBUG"] === "1",
  });
}
