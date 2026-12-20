// Adds our own fields to Express's Request type.
export {};

declare global {
  namespace Express {
    interface Request {
      /** Set by apiKeyAuth: the project that owns the API key. */
      projectId?: string;
    }
  }
}
