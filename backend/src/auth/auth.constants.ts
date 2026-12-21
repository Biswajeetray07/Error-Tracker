// Auth timing rules shared by the repository (which enforces them) and the service (which
// reports them to clients as countdowns). Kept apart from the repository so tests that mock
// the repository still get the real values.

/** SEC-01: minimum time between two code emails for the same active code or sign-up email. */
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;

/** How long an emailed sign-up code is valid. */
export const REGISTRATION_CODE_TTL_MS = 10 * 60 * 1000;

/** How long a sign-up can be finished (with "resend code") before registering again. */
export const REGISTRATION_TTL_MS = 24 * 60 * 60 * 1000;
