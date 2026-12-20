// Tracewise SDK for Node.js
//
//   import Tracewise from "tracewise-sdk";
//
//   Tracewise.init({ apiKey: process.env.TRACEWISE_API_KEY!, service: "api", release: "shop@1.4.2" });
//
//   app.use(express.json());
//   app.use(Tracewise.requestHandler());   // request IDs
//   ...routes...
//   app.use(Tracewise.errorHandler());     // report route errors
//
// After init(): uncaught exceptions and unhandled rejections are reported,
// console output is sent as logs, and outgoing fetch/http calls carry the
// request ID to the next service.
import { addBreadcrumb, captureException, captureMessage, flush, init, logger, setTag, setUser } from "./client.js";
import { getRequestId, runWithRequestId } from "./context.js";
import { errorHandler, requestHandler } from "./express.js";

export { addBreadcrumb, captureException, captureMessage, flush, init, logger, setTag, setUser };
export { getRequestId, runWithRequestId };
export { errorHandler, requestHandler };
export type { CaptureOptions } from "./client.js";
export type { Breadcrumb, EventPayload, Frame, LogLevel, LogLine, TracewiseOptions, User } from "./types.js";

const Tracewise = {
  init,
  captureException,
  captureMessage,
  setUser,
  setTag,
  addBreadcrumb,
  logger,
  flush,
  getRequestId,
  runWithRequestId,
  requestHandler,
  errorHandler,
};

export default Tracewise;
