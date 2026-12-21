import { Router } from "express";
import { config } from "../config.js";

/**
 * The two URLs registered in the Tracewise GitHub App's settings. GitHub sends the
 * browser here after sign-in or installation; we pass it on to the dashboard page
 * that finishes "Connect with GitHub". One API URL works for every dashboard
 * (Vite on :5173, Docker on :8080, a deployed site): DASHBOARD_URL says where.
 *
 * Nothing is trusted or stored here: the dashboard page checks the signed state
 * and asks GitHub itself which repos the user can connect (github/app-auth.ts).
 */
export const githubRedirectRouter = Router();

const page = () => `${config.DASHBOARD_URL.replace(/\/+$/, "")}/github/callback`;

// Callback URL: after GitHub sign-in -> ?code=&state= (or ?error=&error_description=)
githubRedirectRouter.get("/callback", (req, res) => {
  const pass = new URLSearchParams();
  for (const key of ["code", "state", "error", "error_description"]) {
    const value = req.query[key];
    if (typeof value === "string" && value.length <= 4000) pass.set(key, value);
  }
  res.redirect(302, `${page()}?${pass}`);
});

// Setup URL: after the app was installed or its repositories changed -> sign in again to list them
githubRedirectRouter.get("/setup", (_req, res) => {
  res.redirect(302, `${page()}?installed=1`);
});
