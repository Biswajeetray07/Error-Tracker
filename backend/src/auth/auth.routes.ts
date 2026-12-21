import { Router } from "express";
import { authenticate } from "../middleware/authenticate.js";
import { authController } from "./auth.controller.js";
import {
  changePasswordUserLimit,
  forgotPasswordEmailLimit,
  forgotPasswordIpLimit,
  loginEmailLimit,
  loginIpLimit,
  registerIpLimit,
  resendVerificationIpLimit,
  resendVerificationTokenLimit,
  resetPasswordEmailLimit,
  resetPasswordIpLimit,
  verifyIpLimit,
  verifyTokenLimit,
} from "./auth.rate-limits.js";
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from "./auth.validator.js";
import { validate } from "./validate.js";

/** Dashboard sign-in, mounted at /api/auth */
export const authRouter = Router();

// SEC-01: per-address limits run before validation; per-address+email (or +token) limits run
// after it (they key on the validated value). See auth.rate-limits.ts.

// Registration: starts a pending sign-up, emails a code, returns the registration token.
// No account exists until the code is verified.
authRouter.post("/register", registerIpLimit, validate(registerSchema), authController.register);

// Resend code: emails a new code for the pending sign-up behind the registration token
authRouter.post(
  "/resend-verification",
  resendVerificationIpLimit,
  validate(resendVerificationSchema),
  resendVerificationTokenLimit,
  authController.resendVerification,
);

// Verify code: creates the verified account and signs the user in (refresh cookie + access token)
authRouter.post("/verify", verifyIpLimit, validate(verifyEmailSchema), verifyTokenLimit, authController.verifyEmail);

// Login: sets the HttpOnly refresh cookie, returns the access token in JSON
authRouter.post("/login", loginIpLimit, validate(loginSchema), loginEmailLimit, authController.login);

// Refresh: rotates the refresh token (concurrency-safe), returns a new access token
authRouter.post("/refresh", authController.refresh);

// Logout: revokes this session and clears the refresh cookie
authRouter.post("/logout", authController.logout);

// Forgot password: emails a code if the account exists
authRouter.post("/forgot-password", forgotPasswordIpLimit, validate(forgotPasswordSchema), forgotPasswordEmailLimit, authController.forgotPassword);

// Reset password: checks the code, sets the password, revokes every session
authRouter.post("/reset-password", resetPasswordIpLimit, validate(resetPasswordSchema), resetPasswordEmailLimit, authController.resetPassword);

// Change password (signed in): sets the password, revokes every session
authRouter.patch("/change-password", authenticate, changePasswordUserLimit, validate(changePasswordSchema), authController.changePassword);

// Who is signed in
authRouter.get("/me", authenticate, authController.me);
