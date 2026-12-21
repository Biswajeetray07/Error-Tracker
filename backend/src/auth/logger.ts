// Small logger with pino's call shape (fields first, then the message), printed to the terminal.
// Callers pass safe fields only: never an email address, a code, a token or a password.

type Fields = Record<string, unknown>;

function print(write: (...args: unknown[]) => void, level: string, fieldsOrMessage: Fields | string, message?: string) {
  if (typeof fieldsOrMessage === "string") write(`[auth] ${level}: ${fieldsOrMessage}`);
  else write(`[auth] ${level}: ${message ?? ""}`, fieldsOrMessage);
}

export const logger = {
  info: (fieldsOrMessage: Fields | string, message?: string) => print(console.log, "info", fieldsOrMessage, message),
  warn: (fieldsOrMessage: Fields | string, message?: string) => print(console.warn, "warn", fieldsOrMessage, message),
  error: (fieldsOrMessage: Fields | string, message?: string) => print(console.error, "error", fieldsOrMessage, message),
};
