import { useState } from "react";
import { Card, CodeBlock, Segmented } from "./ui";

/** Where apps send their errors (shown in the setup snippets) */
const INGEST_URL: string = import.meta.env.VITE_TRACEWISE_ENDPOINT ?? "http://localhost:4000";

/**
 * The SDK set-up code for Node.js (server key, read from .env) or the browser (browser key,
 * in the page). Settings and guided setup.
 */
export function SetupSnippet({ serverKey, browserKey }: { serverKey: string; browserKey: string }) {
  const [tab, setTab] = useState<"node" | "browser">("node");

  const node = `// Install: see /docs#install (the SDK is not on npm yet)
// .env (secret, keep it out of git):  TRACEWISE_KEY=${serverKey}
import express from "express";
import Tracewise from "tracewise-sdk";

Tracewise.init({
  apiKey: process.env.TRACEWISE_KEY,  // the server key
  endpoint: "${INGEST_URL}",
  service: "api",            // name of this service
  release: "my-app@1.0.0",   // version of this code
});

const app = express();
app.use(express.json());
app.use(Tracewise.requestHandler()); // request IDs across services
// ... your routes ...
app.use(Tracewise.errorHandler());   // report route errors`;

  const browser = `// Install: see /docs#install (the SDK is not on npm yet)
import Tracewise from "tracewise-sdk/browser";

Tracewise.init({
  apiKey: "${browserKey}",  // the browser key: public
  endpoint: "${INGEST_URL}",
  release: "my-web@1.0.0",
  // Calls to these get x-request-id, linking browser errors to backend logs
  propagateTo: [window.location.origin],
});`;

  return (
    <Card
      title={tab === "node" ? "Node.js (Express)" : "Browser"}
      description={
        tab === "node"
          ? "Server key, from .env. Crashes and logs are sent by themselves."
          : "Browser key. Errors arrive with the clicks and calls that led to them."
      }
      actions={
        <Segmented
          label="Platform"
          value={tab}
          onChange={setTab}
          options={[
            { value: "node", label: "Node.js" },
            { value: "browser", label: "Browser" },
          ]}
        />
      }
    >
      <CodeBlock code={tab === "node" ? node : browser} />
    </Card>
  );
}
