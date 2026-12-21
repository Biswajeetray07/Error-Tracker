// Adds our own fields to Express's Request type.
export {};

declare global {
  namespace Express {
    interface Request {
      /** The project in scope: set by apiKeyAuth (SDK) or requireProjectOwner (dashboard). */
      projectId?: string;
      /** The signed-in dashboard user's id: set by authenticate (requireAuth). */
      userId?: string;
      /** The signed-in dashboard user: set by authenticate. */
      user?: { id: string; email: string; name: string | null; isEmailVerified: boolean; createdAt: Date; role: "user" | "admin" };
    }
  }
}
