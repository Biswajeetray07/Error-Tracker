// Adds our own fields to Express's Request type.
export {};

declare global {
  namespace Express {
    interface Request {
      /** The project in scope: set by apiKeyAuth (SDK) or requireProjectOwner (dashboard). */
      projectId?: string;
      /** The logged-in dashboard user: set by requireAuth. */
      userId?: string;
    }
  }
}
