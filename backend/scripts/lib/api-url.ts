// Where test scripts reach the Tracewise API. Default: this machine's API
// (PORT in backend/.env). Inside Docker another container can be named, e.g.
//   docker compose exec -e TW_API_URL=http://api:4000 worker npm run test:alerts
import { config } from "../../src/config.js";

export const API_BASE = process.env["TW_API_URL"] ?? `http://localhost:${config.PORT}`;
