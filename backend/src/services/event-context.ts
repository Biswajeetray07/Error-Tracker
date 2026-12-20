import { Types } from "mongoose";
import { EventModel, LogEntryModel } from "../models/index.js";

/** How far back to look for "the logs leading up to" a crash */
const LOOKBACK_MS = 5 * 60 * 1000;
/** Max log lines from the crashing service before the crash */
const RECENT_LOGS = 50;
/** Max log lines for one request across all services */
const REQUEST_LOGS = 500;

const LOG_FIELDS = { _id: 1, service: 1, level: 1, message: 1, attributes: 1, requestId: 1, timestamp: 1 } as const;

/**
 * Everything needed to understand one crash:
 * - requestLogs: every log line with the same requestId, from EVERY service,
 *   in time order. This is the cross-service view: e.g. the "api" service
 *   received the request, called "payments", and "payments" crashed.
 * - recentLogs: the last lines the crashing service logged before the crash
 *   (useful when the crash has no requestId, e.g. a background job).
 *
 * Note: lines from different machines are ordered by each machine's clock,
 * so a few milliseconds of clock difference can swap neighbouring lines.
 *
 * @returns null if the event does not exist in this project
 */
export async function getEventContext(projectId: string, eventObjectId: string) {
  if (!Types.ObjectId.isValid(eventObjectId)) return null;

  const event = await EventModel.findOne({ _id: eventObjectId, projectId }).lean();
  if (!event) return null;

  const crashedAt = event.timestamp;

  const requestLogs = event.requestId
    ? await LogEntryModel.find({ projectId, requestId: event.requestId }, LOG_FIELDS)
        .sort({ timestamp: 1 })
        .limit(REQUEST_LOGS)
        .lean()
    : [];

  const recentLogs = (
    await LogEntryModel.find(
      {
        projectId,
        ...(event.service ? { service: event.service } : {}),
        timestamp: { $lte: crashedAt, $gte: new Date(crashedAt.getTime() - LOOKBACK_MS) },
      },
      LOG_FIELDS,
    )
      .sort({ timestamp: -1 })
      .limit(RECENT_LOGS)
      .lean()
  ).reverse(); // oldest first

  const services = [...new Set(requestLogs.map((l) => l.service).filter(Boolean))];

  return {
    event: {
      id: event._id.toString(),
      eventId: event.eventId,
      issueId: event.issueId.toString(),
      service: event.service,
      requestId: event.requestId,
      timestamp: crashedAt,
    },
    /** Services that took part in this request (e.g. ["api", "payments"]) */
    services,
    requestLogs,
    recentLogs,
  };
}
