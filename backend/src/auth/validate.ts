import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { z } from "zod";

/**
 * Validates and transforms the request body with a zod schema: the parsed body goes to
 * res.locals.body and req.body. A ZodError goes to the error handler (400 with the issues).
 */
export const validate =
  <B = unknown>(schema: z.ZodType<B>): RequestHandler =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = await schema.parseAsync(req.body ?? {});
      res.locals["body"] = parsed;
      req.body = parsed;
      next();
    } catch (error) {
      next(error);
    }
  };
