import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AuthService } from "./auth.service.js";
import { authRepository } from "./auth.repository.js";
import { emailService } from "./email.js";
import { logger } from "./logger.js";
import { ConflictError, NotFoundError, TooManyRequestsError } from "./errors.js";
import {
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  hashToken,
} from "./tokens.js";
import jwt from "jsonwebtoken";
import { createHash } from "node:crypto";
import { hashOTP } from "./otp.js";
import { comparePassword, hashPassword, PasswordHashInputError } from "./password.js";
import bcrypt from "bcryptjs";
import { BadRequestError, UnauthorizedError } from "./errors.js";

// Shapes of the stored records, as the repository returns them
interface User {
  id: string;
  email: string;
  passwordHash: string;
  name: string | null;
  isEmailVerified: boolean;
  tokenVersion: number;
  verifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface Session {
  id: string;
  userId: string;
  tokenHash: string;
  userAgent: string | null;
  ipAddress: string | null;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface PendingRegistration {
  id: string;
  email: string;
  passwordHash: string;
  name: string | null;
  tokenHash: string;
  otpHash: string;
  codeExpiresAt: Date;
  attempts: number;
  maxAttempts: number;
  sentAt: Date;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

interface PasswordReset {
  id: string;
  userId: string;
  otpHash: string;
  expiresAt: Date;
  attempts: number;
  maxAttempts: number;
  consumedAt: Date | null;
  sentAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

// Only persistence and email delivery are mocked. JWT signing/verification,
// token hashing, OTP hashing and bcrypt run for real so assertions are meaningful.
vi.mock("./auth.repository.js", () => ({
  authRepository: {
    findSessionByTokenHash: vi.fn(),
    revokeAllUserSessions: vi.fn(),
    rotateSession: vi.fn(),
    createSession: vi.fn(),
    findUserByEmail: vi.fn(),
    createPendingRegistration: vi.fn(),
    findPendingRegistrationByTokenHash: vi.fn(),
    claimPendingRegistrationAttempt: vi.fn(),
    rotatePendingRegistrationCode: vi.fn(),
    completePendingRegistration: vi.fn(),
    issuePasswordResetOtp: vi.fn(),
    findUserWithLatestPasswordReset: vi.fn(),
    claimPasswordResetAttempt: vi.fn(),
    completePasswordReset: vi.fn(),
    updatePasswordAndRevokeSessions: vi.fn(),
    findUserPasswordHashById: vi.fn(),
    revokeSessionByTokenHash: vi.fn(),
  },
}));

vi.mock("./email.js", () => ({
  emailService: {
    sendVerificationOTP: vi.fn(),
    sendPasswordResetOTP: vi.fn(),
  },
}));

const mockRepo = vi.mocked(authRepository);
const mockEmail = vi.mocked(emailService);

// ─── Fixtures ────────────────────────────────────────────────────────────────

const NOW = new Date("2026-11-06T12:00:00.000Z");
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

const USER_ID = "00000000-0000-4000-8000-000000000001";
const SESSION_ID = "00000000-0000-4000-8000-000000000002";
const REGISTRATION_ID = "00000000-0000-4000-8000-000000000003";
const RESET_ID = "00000000-0000-4000-8000-000000000004";
/** A well-formed registration token (43 base64url characters). */
const REGISTRATION_TOKEN = "r".repeat(43);
const EMAIL = "user@example.com";
const VALID_OTP = "123456";
const WRONG_OTP = "654321";
const NEW_PASSWORD = "brand-new-password";

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: USER_ID,
    email: EMAIL,
    passwordHash: "$2b$10$existinghashplaceholderexistinghashplaceholde",
    name: "Test User",
    isEmailVerified: true,
    tokenVersion: 0,
    verifiedAt: new Date(NOW.getTime() - 30 * DAY),
    createdAt: new Date(NOW.getTime() - 30 * DAY),
    updatedAt: new Date(NOW.getTime() - 30 * DAY),
    ...overrides,
  };
}

function makeSession(
  tokenHash: string,
  overrides: Partial<Session> = {},
  user: User | null = makeUser(),
): Session & { user: User } {
  return {
    id: SESSION_ID,
    userId: USER_ID,
    tokenHash,
    userAgent: "old-agent",
    ipAddress: "10.0.0.1",
    expiresAt: new Date(NOW.getTime() + 6 * DAY),
    revokedAt: null,
    createdAt: new Date(NOW.getTime() - DAY),
    updatedAt: new Date(NOW.getTime() - DAY),
    ...overrides,
    user: user as User,
  };
}

function makePendingRegistration(
  overrides: Partial<PendingRegistration> = {},
): PendingRegistration {
  return {
    id: REGISTRATION_ID,
    email: EMAIL,
    passwordHash: "$2b$10$pendinghashplaceholderpendinghashplaceholder",
    name: "Test User",
    tokenHash: hashToken(REGISTRATION_TOKEN),
    otpHash: hashOTP(VALID_OTP, "email-verification"),
    codeExpiresAt: new Date(NOW.getTime() + 5 * MINUTE),
    attempts: 0,
    maxAttempts: 5,
    sentAt: new Date(NOW.getTime() - 5 * MINUTE),
    expiresAt: new Date(NOW.getTime() + 20 * 60 * MINUTE),
    createdAt: new Date(NOW.getTime() - 5 * MINUTE),
    updatedAt: new Date(NOW.getTime() - 5 * MINUTE),
    ...overrides,
  };
}

/** The repository's CREATED result for a new sign-up. */
function arrangeCreatedRegistration(name: string | null = "Test User") {
  mockRepo.findUserByEmail.mockResolvedValue(null);
  mockRepo.createPendingRegistration.mockResolvedValue({
    status: "CREATED",
    registration: { id: REGISTRATION_ID, email: EMAIL, name },
  });
}

/** The repository's ROTATED result for "resend code". */
function arrangeRotatedCode(codeExpiresAt = new Date(NOW.getTime() + 10 * MINUTE)) {
  mockRepo.rotatePendingRegistrationCode.mockResolvedValue({
    status: "ROTATED",
    registration: { id: REGISTRATION_ID, email: EMAIL, name: "Test User" },
    codeExpiresAt,
  });
}

/** A live sign-up whose code the claim accepts, completing into a new verified user. */
function arrangeVerifiableRegistration(overrides: Partial<PendingRegistration> = {}) {
  mockRepo.findPendingRegistrationByTokenHash.mockResolvedValue(makePendingRegistration(overrides));
  mockRepo.claimPendingRegistrationAttempt.mockResolvedValue({ status: "CLAIMED" });
  mockRepo.completePendingRegistration.mockResolvedValue({
    status: "COMPLETED",
    user: { id: USER_ID, email: EMAIL, name: "Test User", tokenVersion: 0 },
  });
  mockRepo.createSession.mockResolvedValue(makeSession("created"));
}

function makeReset(overrides: Partial<PasswordReset> = {}): PasswordReset {
  return {
    id: RESET_ID,
    userId: USER_ID,
    otpHash: hashOTP(VALID_OTP, "password-reset"),
    expiresAt: new Date(NOW.getTime() + 5 * MINUTE),
    attempts: 0,
    maxAttempts: 5,
    consumedAt: null,
    sentAt: new Date(NOW.getTime() - 5 * MINUTE),
    createdAt: new Date(NOW.getTime() - 5 * MINUTE),
    updatedAt: new Date(NOW.getTime() - 5 * MINUTE),
    ...overrides,
  };
}

function userWithResets(
  passwordResets: PasswordReset[],
): User & { passwordResets: PasswordReset[] } {
  return { ...makeUser(), passwordResets };
}

/** Signs a refresh token as if it had been issued `ageMs` before NOW. */
function issueRefreshToken(ageMs: number): string {
  vi.setSystemTime(new Date(NOW.getTime() - ageMs));
  const token = signRefreshToken({ userId: USER_ID });
  vi.setSystemTime(NOW);
  return token;
}

// ─── Setup ───────────────────────────────────────────────────────────────────

let service: AuthService;

beforeEach(() => {
  vi.clearAllMocks();
  // Fake only Date: bcryptjs schedules its async work on real timers.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  service = new AuthService();
});

afterEach(() => {
  vi.useRealTimers();
});

// ─── refreshSession ──────────────────────────────────────────────────────────

describe("AuthService.refreshSession", () => {
  const META = { userAgent: "new-agent", ipAddress: "10.0.0.2" };

  describe("token validation", () => {
    it("rejects a missing refresh token without touching the database", async () => {
      await expect(service.refreshSession("")).rejects.toMatchObject({
        statusCode: 401,
        message: "Refresh token is required",
      });
      expect(mockRepo.findSessionByTokenHash).not.toHaveBeenCalled();
    });

    it("rejects a malformed refresh token without touching the database", async () => {
      await expect(service.refreshSession("not-a-jwt")).rejects.toMatchObject({
        statusCode: 401,
        message: "Invalid or expired refresh token",
      });
      expect(mockRepo.findSessionByTokenHash).not.toHaveBeenCalled();
    });

    it("rejects an access token presented as a refresh token", async () => {
      const accessToken = signAccessToken({ userId: USER_ID });

      await expect(service.refreshSession(accessToken)).rejects.toMatchObject({
        statusCode: 401,
        message: "Invalid or expired refresh token",
      });
      expect(mockRepo.findSessionByTokenHash).not.toHaveBeenCalled();
    });

    it("rejects a refresh token whose JWT has expired", async () => {
      const expiredToken = issueRefreshToken(8 * DAY);

      await expect(service.refreshSession(expiredToken)).rejects.toMatchObject({
        statusCode: 401,
        message: "Invalid or expired refresh token",
      });
      expect(mockRepo.findSessionByTokenHash).not.toHaveBeenCalled();
    });
  });

  describe("session state", () => {
    it("looks the session up by the SHA-256 hash of the token and rejects an unknown session", async () => {
      const token = issueRefreshToken(MINUTE);
      mockRepo.findSessionByTokenHash.mockResolvedValue(null);

      await expect(service.refreshSession(token)).rejects.toMatchObject({
        statusCode: 401,
        message: "Invalid refresh token",
      });
      expect(mockRepo.findSessionByTokenHash).toHaveBeenCalledWith(hashToken(token));
      expect(mockRepo.rotateSession).not.toHaveBeenCalled();
    });

    it("rejects a session past its expiry without rotating", async () => {
      const token = issueRefreshToken(MINUTE);
      mockRepo.findSessionByTokenHash.mockResolvedValue(
        makeSession(hashToken(token), { expiresAt: new Date(NOW.getTime() - SECOND) }),
      );

      await expect(service.refreshSession(token)).rejects.toMatchObject({
        statusCode: 401,
        message: "Session has expired. Please log in again.",
      });
      expect(mockRepo.rotateSession).not.toHaveBeenCalled();
    });

    it("treats a session expiring exactly now as expired", async () => {
      const token = issueRefreshToken(MINUTE);
      mockRepo.findSessionByTokenHash.mockResolvedValue(
        makeSession(hashToken(token), { expiresAt: new Date(NOW) }),
      );

      await expect(service.refreshSession(token)).rejects.toMatchObject({
        statusCode: 401,
        message: "Session has expired. Please log in again.",
      });
      expect(mockRepo.rotateSession).not.toHaveBeenCalled();
    });

    it("rejects a session whose user is not email-verified", async () => {
      const token = issueRefreshToken(MINUTE);
      mockRepo.findSessionByTokenHash.mockResolvedValue(
        makeSession(hashToken(token), {}, makeUser({ isEmailVerified: false })),
      );

      await expect(service.refreshSession(token)).rejects.toMatchObject({
        statusCode: 401,
        message: "User not found or unverified",
      });
      expect(mockRepo.rotateSession).not.toHaveBeenCalled();
    });

    it("rejects a session with no associated user", async () => {
      const token = issueRefreshToken(MINUTE);
      mockRepo.findSessionByTokenHash.mockResolvedValue(
        makeSession(hashToken(token), {}, null),
      );

      await expect(service.refreshSession(token)).rejects.toMatchObject({
        statusCode: 401,
        message: "User not found or unverified",
      });
      expect(mockRepo.rotateSession).not.toHaveBeenCalled();
    });
  });

  describe("reused (already revoked) tokens", () => {
    it("treats reuse outside the 15s grace window as theft and revokes every session of the user", async () => {
      const token = issueRefreshToken(MINUTE);
      mockRepo.findSessionByTokenHash.mockResolvedValue(
        makeSession(hashToken(token), { revokedAt: new Date(NOW.getTime() - 16 * SECOND) }),
      );

      await expect(service.refreshSession(token)).rejects.toMatchObject({
        statusCode: 401,
        message: expect.stringContaining("Refresh token reuse detected"),
      });
      expect(mockRepo.revokeAllUserSessions).toHaveBeenCalledTimes(1);
      expect(mockRepo.revokeAllUserSessions).toHaveBeenCalledWith(USER_ID);
      expect(mockRepo.rotateSession).not.toHaveBeenCalled();
    });

    it("rejects reuse inside the grace window without revoking the user's other sessions", async () => {
      const token = issueRefreshToken(MINUTE);
      mockRepo.findSessionByTokenHash.mockResolvedValue(
        makeSession(hashToken(token), { revokedAt: new Date(NOW.getTime() - 5 * SECOND) }),
      );

      await expect(service.refreshSession(token)).rejects.toMatchObject({
        statusCode: 401,
        message: expect.stringContaining("already refreshed from another request"),
      });
      expect(mockRepo.revokeAllUserSessions).not.toHaveBeenCalled();
      expect(mockRepo.rotateSession).not.toHaveBeenCalled();
    });

    it("still treats reuse at exactly 15s as inside the grace window", async () => {
      const token = issueRefreshToken(MINUTE);
      mockRepo.findSessionByTokenHash.mockResolvedValue(
        makeSession(hashToken(token), { revokedAt: new Date(NOW.getTime() - 15 * SECOND) }),
      );

      await expect(service.refreshSession(token)).rejects.toBeInstanceOf(UnauthorizedError);
      expect(mockRepo.revokeAllUserSessions).not.toHaveBeenCalled();
    });

    it("checks reuse before expiry, so a revoked token is never rotated even if the session is still valid", async () => {
      const token = issueRefreshToken(MINUTE);
      mockRepo.findSessionByTokenHash.mockResolvedValue(
        makeSession(hashToken(token), {
          revokedAt: new Date(NOW.getTime() - DAY),
          expiresAt: new Date(NOW.getTime() + DAY),
        }),
      );

      await expect(service.refreshSession(token)).rejects.toBeInstanceOf(UnauthorizedError);
      expect(mockRepo.rotateSession).not.toHaveBeenCalled();
    });
  });

  describe("successful rotation", () => {
    it("rotates the session and returns a fresh, verifiable access/refresh token pair", async () => {
      const oldToken = issueRefreshToken(MINUTE);
      mockRepo.findSessionByTokenHash.mockResolvedValue(makeSession(hashToken(oldToken)));
      mockRepo.rotateSession.mockResolvedValue(makeSession("new-hash"));

      const result = await service.refreshSession(oldToken, META);

      expect(verifyAccessToken(result.accessToken).userId).toBe(USER_ID);
      expect(verifyRefreshToken(result.refreshToken).userId).toBe(USER_ID);
      expect(result.refreshToken).not.toBe(oldToken);

      expect(mockRepo.rotateSession).toHaveBeenCalledTimes(1);
      expect(mockRepo.rotateSession).toHaveBeenCalledWith(SESSION_ID, {
        userId: USER_ID,
        tokenHash: hashToken(result.refreshToken),
        userAgent: META.userAgent,
        ipAddress: META.ipAddress,
        expiresAt: new Date(NOW.getTime() + 7 * DAY),
      });
      expect(mockRepo.revokeAllUserSessions).not.toHaveBeenCalled();
    });

    it("persists only the hash of the new refresh token, never the raw token", async () => {
      const oldToken = issueRefreshToken(MINUTE);
      mockRepo.findSessionByTokenHash.mockResolvedValue(makeSession(hashToken(oldToken)));
      mockRepo.rotateSession.mockResolvedValue(makeSession("new-hash"));

      const result = await service.refreshSession(oldToken, META);

      const [, persisted] = mockRepo.rotateSession.mock.calls[0]!;
      expect(persisted.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(persisted.tokenHash).not.toBe(result.refreshToken);
      expect(JSON.stringify(mockRepo.rotateSession.mock.calls)).not.toContain(result.refreshToken);
    });

    it("issues a distinct token with a new jti even when rotating in the same second it was issued", async () => {
      const oldToken = issueRefreshToken(0);
      mockRepo.findSessionByTokenHash.mockResolvedValue(makeSession(hashToken(oldToken)));
      mockRepo.rotateSession.mockResolvedValue(makeSession("new-hash"));

      const result = await service.refreshSession(oldToken, META);

      const oldClaims = jwt.decode(oldToken) as jwt.JwtPayload;
      const newClaims = jwt.decode(result.refreshToken) as jwt.JwtPayload;
      expect(newClaims.iat).toBe(oldClaims.iat);
      expect(newClaims.jti).toEqual(expect.any(String));
      expect(newClaims.jti).not.toBe(oldClaims.jti);
      expect(result.refreshToken).not.toBe(oldToken);

      const [, persisted] = mockRepo.rotateSession.mock.calls[0]!;
      expect(persisted.tokenHash).toBe(hashToken(result.refreshToken));
      expect(persisted.tokenHash).not.toBe(hashToken(oldToken));
    });

    it("rejects when a concurrent request already claimed the rotation", async () => {
      const oldToken = issueRefreshToken(MINUTE);
      mockRepo.findSessionByTokenHash.mockResolvedValue(makeSession(hashToken(oldToken)));
      mockRepo.rotateSession.mockResolvedValue(null);

      await expect(service.refreshSession(oldToken, META)).rejects.toMatchObject({
        statusCode: 401,
        message: expect.stringContaining("already refreshed concurrently"),
      });
      expect(mockRepo.revokeAllUserSessions).not.toHaveBeenCalled();
    });
  });
});

// ─── login ───────────────────────────────────────────────────────────────────

describe("AuthService.login — refresh token issuance", () => {
  const PASSWORD = "correct-password";
  const META = { userAgent: "agent", ipAddress: "10.0.0.3" };
  let realHash: string;

  beforeEach(async () => {
    realHash ??= await hashPassword(PASSWORD);
    mockRepo.findUserByEmail.mockResolvedValue(makeUser({ passwordHash: realHash }));
    mockRepo.createSession.mockResolvedValue(makeSession("created"));
  });

  it("issues distinct refresh tokens with distinct jtis for two logins in the same second", async () => {
    const first = await service.login({ email: EMAIL, password: PASSWORD }, META);
    const second = await service.login({ email: EMAIL, password: PASSWORD }, META);

    const a = jwt.decode(first.refreshToken) as jwt.JwtPayload;
    const b = jwt.decode(second.refreshToken) as jwt.JwtPayload;
    expect(a.iat).toBe(b.iat);
    expect(a.jti).toEqual(expect.any(String));
    expect(b.jti).toEqual(expect.any(String));
    expect(a.jti).not.toBe(b.jti);
    expect(first.refreshToken).not.toBe(second.refreshToken);

    expect(verifyRefreshToken(first.refreshToken)).toEqual({ userId: USER_ID });
    expect(verifyRefreshToken(second.refreshToken)).toEqual({ userId: USER_ID });

    const [firstSession] = mockRepo.createSession.mock.calls[0]!;
    const [secondSession] = mockRepo.createSession.mock.calls[1]!;
    expect(firstSession.tokenHash).not.toBe(secondSession.tokenHash);
  });

  it("persists only the SHA-256 hash of the login refresh token, never the raw token", async () => {
    const result = await service.login({ email: EMAIL, password: PASSWORD }, META);

    expect(mockRepo.createSession).toHaveBeenCalledTimes(1);
    const [persisted] = mockRepo.createSession.mock.calls[0]!;
    expect(persisted).toEqual({
      userId: USER_ID,
      tokenHash: hashToken(result.refreshToken),
      userAgent: META.userAgent,
      ipAddress: META.ipAddress,
      expiresAt: new Date(NOW.getTime() + 7 * DAY),
    });
    expect(persisted.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(mockRepo.createSession.mock.calls)).not.toContain(result.refreshToken);
  });

  it("keeps the access token unchanged: userId claim, no jti", async () => {
    const result = await service.login({ email: EMAIL, password: PASSWORD }, META);

    const claims = jwt.decode(result.accessToken) as jwt.JwtPayload;
    expect(verifyAccessToken(result.accessToken).userId).toBe(USER_ID);
    expect(claims.jti).toBeUndefined();
  });
});

// ─── register (pending sign-up) ──────────────────────────────────────────────

describe("AuthService.register — pending sign-up", () => {
  const PASSWORD = "a-strong-password";

  it("stores a pending sign-up and returns the token with server-side countdowns", async () => {
    arrangeCreatedRegistration();

    const result = await service.register({ email: EMAIL, password: PASSWORD, name: "Test User" });

    expect(result).toEqual({
      registrationToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      email: EMAIL,
      codeExpiresInSeconds: 600,
      resendAvailableInSeconds: 60,
    });

    expect(mockRepo.createPendingRegistration).toHaveBeenCalledTimes(1);
    const [persisted] = mockRepo.createPendingRegistration.mock.calls[0]!;
    expect(persisted.email).toBe(EMAIL);
    expect(persisted.name).toBe("Test User");
    // Only hashes are stored: the token's SHA-256 and a bcrypt hash of the password
    expect(persisted.tokenHash).toBe(hashToken(result.registrationToken));
    expect(JSON.stringify(persisted)).not.toContain(result.registrationToken);
    await expect(comparePassword(PASSWORD, persisted.passwordHash)).resolves.toBe(true);
  });

  it("emails the exact code whose hash was stored, after the write", async () => {
    arrangeCreatedRegistration();

    await service.register({ email: EMAIL, password: PASSWORD });

    expect(mockEmail.sendVerificationOTP).toHaveBeenCalledTimes(1);
    const [to, name, sentOtp] = mockEmail.sendVerificationOTP.mock.calls[0]!;
    expect(to).toBe(EMAIL);
    expect(name).toBe("Test User");
    expect(sentOtp).toMatch(/^\d{6}$/);
    expect(mockRepo.createPendingRegistration.mock.calls[0]![0].otpHash).toBe(
      hashOTP(sentOtp, "email-verification"),
    );
    expect(mockRepo.createPendingRegistration.mock.invocationCallOrder[0]!).toBeLessThan(
      mockEmail.sendVerificationOTP.mock.invocationCallOrder[0]!,
    );
  });

  it("issues a different token for every sign-up", async () => {
    arrangeCreatedRegistration();

    const first = await service.register({ email: EMAIL, password: PASSWORD });
    const second = await service.register({ email: EMAIL, password: PASSWORD });

    expect(first.registrationToken).not.toBe(second.registrationToken);
  });

  it("addresses the email with a fallback name when none was given", async () => {
    arrangeCreatedRegistration(null);

    await service.register({ email: EMAIL, password: PASSWORD });

    expect(mockEmail.sendVerificationOTP.mock.calls[0]![1]).toBe("there");
  });

  it("rejects a verified account with 409 before any hashing or write", async () => {
    mockRepo.findUserByEmail.mockResolvedValue(makeUser({ isEmailVerified: true }));

    const result = service.register({ email: EMAIL, password: PASSWORD });

    await expect(result).rejects.toBeInstanceOf(ConflictError);
    await expect(result).rejects.toMatchObject({
      statusCode: 409,
      message: "An account with this email already exists",
    });
    expect(mockRepo.createPendingRegistration).not.toHaveBeenCalled();
    expect(mockEmail.sendVerificationOTP).not.toHaveBeenCalled();
  });

  it("rejects with 409 when the repository finds a verified account under the lock", async () => {
    mockRepo.findUserByEmail.mockResolvedValue(null);
    mockRepo.createPendingRegistration.mockResolvedValue({ status: "ACCOUNT_EXISTS" });

    await expect(service.register({ email: EMAIL, password: PASSWORD })).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(mockEmail.sendVerificationOTP).not.toHaveBeenCalled();
  });

  it("does not block on an old unverified account: a new sign-up is started", async () => {
    mockRepo.findUserByEmail.mockResolvedValue(makeUser({ isEmailVerified: false, verifiedAt: null }));
    mockRepo.createPendingRegistration.mockResolvedValue({
      status: "CREATED",
      registration: { id: REGISTRATION_ID, email: EMAIL, name: null },
    });

    await expect(service.register({ email: EMAIL, password: PASSWORD })).resolves.toMatchObject({
      email: EMAIL,
    });
    expect(mockEmail.sendVerificationOTP).toHaveBeenCalledTimes(1);
  });

  it("answers 429 with Retry-After while a code for this email was just sent, and sends nothing", async () => {
    mockRepo.findUserByEmail.mockResolvedValue(null);
    mockRepo.createPendingRegistration.mockResolvedValue({ status: "COOLDOWN", retryAfterMs: 41_500 });

    const result = service.register({ email: EMAIL, password: PASSWORD });

    await expect(result).rejects.toBeInstanceOf(TooManyRequestsError);
    await expect(result).rejects.toMatchObject({ statusCode: 429, retryAfterSeconds: 42 });
    expect(mockEmail.sendVerificationOTP).not.toHaveBeenCalled();
  });
});

// ─── resendVerification (new code for a pending sign-up) ─────────────────────

describe("AuthService.resendVerification", () => {
  const input = { registrationToken: REGISTRATION_TOKEN };

  it("rotates the code of the sign-up behind the token's hash and emails that exact code", async () => {
    arrangeRotatedCode();

    const result = await service.resendVerification(input);

    expect(result).toEqual({ codeExpiresInSeconds: 600, resendAvailableInSeconds: 60 });
    expect(mockRepo.rotatePendingRegistrationCode).toHaveBeenCalledTimes(1);
    const [tokenHash, otpHash] = mockRepo.rotatePendingRegistrationCode.mock.calls[0]!;
    expect(tokenHash).toBe(hashToken(REGISTRATION_TOKEN));

    expect(mockEmail.sendVerificationOTP).toHaveBeenCalledTimes(1);
    const [to, , sentOtp] = mockEmail.sendVerificationOTP.mock.calls[0]!;
    expect(to).toBe(EMAIL);
    expect(otpHash).toBe(hashOTP(sentOtp, "email-verification"));
  });

  it("reports the real remaining time when the new code is capped by the sign-up's own expiry", async () => {
    arrangeRotatedCode(new Date(NOW.getTime() + 3 * MINUTE + 200));

    const result = await service.resendVerification(input);

    expect(result.codeExpiresInSeconds).toBe(181);
  });

  it("answers 404 when there is no live sign-up behind the token, and sends nothing", async () => {
    mockRepo.rotatePendingRegistrationCode.mockResolvedValue({ status: "NOT_FOUND" });

    const result = service.resendVerification(input);

    await expect(result).rejects.toBeInstanceOf(NotFoundError);
    await expect(result).rejects.toMatchObject({
      statusCode: 404,
      message: expect.stringContaining("register again"),
    });
    expect(mockEmail.sendVerificationOTP).not.toHaveBeenCalled();
  });

  it("answers 429 until the locked code expires, and sends nothing", async () => {
    mockRepo.rotatePendingRegistrationCode.mockResolvedValue({ status: "LOCKED", retryAfterMs: 4 * MINUTE });

    const result = service.resendVerification(input);

    await expect(result).rejects.toMatchObject({ statusCode: 429, retryAfterSeconds: 240 });
    await expect(result).rejects.toMatchObject({ message: expect.stringContaining("Too many failed attempts") });
    expect(mockEmail.sendVerificationOTP).not.toHaveBeenCalled();
  });

  it("answers 429 with Retry-After within the resend cooldown (SEC-01), and sends nothing", async () => {
    mockRepo.rotatePendingRegistrationCode.mockResolvedValue({ status: "COOLDOWN", retryAfterMs: 30 * SECOND });

    await expect(service.resendVerification(input)).rejects.toMatchObject({
      statusCode: 429,
      retryAfterSeconds: 30,
    });
    expect(mockEmail.sendVerificationOTP).not.toHaveBeenCalled();
  });
});

describe("AuthService.forgotPassword", () => {
  it("does nothing for an unknown email", async () => {
    mockRepo.findUserByEmail.mockResolvedValue(null);

    await service.forgotPassword({ email: EMAIL });

    expect(mockRepo.issuePasswordResetOtp).not.toHaveBeenCalled();
    expect(mockEmail.sendPasswordResetOTP).not.toHaveBeenCalled();
  });

  it.each(["ISSUED", "ROTATED"] as const)(
    "emails the exact code whose hash was persisted when issuance is %s",
    async (status) => {
      mockRepo.findUserByEmail.mockResolvedValue(makeUser());
      mockRepo.issuePasswordResetOtp.mockResolvedValue({ status });

      await service.forgotPassword({ email: EMAIL });

      const [userId, persisted] = mockRepo.issuePasswordResetOtp.mock.calls[0]!;
      expect(userId).toBe(USER_ID);
      expect(persisted.expiresAt).toEqual(new Date(NOW.getTime() + 10 * MINUTE));

      expect(mockEmail.sendPasswordResetOTP).toHaveBeenCalledTimes(1);
      const sentOtp = mockEmail.sendPasswordResetOTP.mock.calls[0]![2];
      expect(persisted.otpHash).toBe(hashOTP(sentOtp, "password-reset"));
    },
  );

  it("sends no email while locked, and the response matches unknown and issued cases", async () => {
    mockRepo.findUserByEmail.mockResolvedValue(null);
    const unknown = await service.forgotPassword({ email: EMAIL });

    mockRepo.findUserByEmail.mockResolvedValue(makeUser());
    mockRepo.issuePasswordResetOtp.mockResolvedValue({ status: "ISSUED" });
    const issued = await service.forgotPassword({ email: EMAIL });

    vi.clearAllMocks();
    mockRepo.findUserByEmail.mockResolvedValue(makeUser());
    mockRepo.issuePasswordResetOtp.mockResolvedValue({ status: "LOCKED" });
    const locked = await service.forgotPassword({ email: EMAIL });

    expect(mockEmail.sendPasswordResetOTP).not.toHaveBeenCalled();
    expect(locked).toEqual(unknown);
    expect(issued).toEqual(unknown);
  });

  it("sends no email within the resend cooldown (SEC-01), and the response matches the unknown case", async () => {
    mockRepo.findUserByEmail.mockResolvedValue(null);
    const unknown = await service.forgotPassword({ email: EMAIL });

    vi.clearAllMocks();
    mockRepo.findUserByEmail.mockResolvedValue(makeUser());
    mockRepo.issuePasswordResetOtp.mockResolvedValue({ status: "COOLDOWN" });
    const cooldown = await service.forgotPassword({ email: EMAIL });

    expect(mockRepo.issuePasswordResetOtp).toHaveBeenCalledTimes(1);
    expect(mockEmail.sendPasswordResetOTP).not.toHaveBeenCalled();
    expect(cooldown).toEqual(unknown);
  });
});

// ─── verifyEmail ─────────────────────────────────────────────────────────────

describe("AuthService.verifyEmail — completes the sign-up and signs in", () => {
  const input = { registrationToken: REGISTRATION_TOKEN, otp: VALID_OTP };
  const META = { userAgent: "agent", ipAddress: "10.0.0.4" };

  it("answers 404 for a token with no sign-up behind it, without claiming anything", async () => {
    mockRepo.findPendingRegistrationByTokenHash.mockResolvedValue(null);

    const result = service.verifyEmail(input);

    await expect(result).rejects.toBeInstanceOf(NotFoundError);
    await expect(result).rejects.toMatchObject({ statusCode: 404 });
    expect(mockRepo.findPendingRegistrationByTokenHash).toHaveBeenCalledWith(hashToken(REGISTRATION_TOKEN));
    expect(mockRepo.claimPendingRegistrationAttempt).not.toHaveBeenCalled();
    expect(mockRepo.completePendingRegistration).not.toHaveBeenCalled();
  });

  it("answers 404 for an expired sign-up (24-hour window over), without claiming anything", async () => {
    mockRepo.findPendingRegistrationByTokenHash.mockResolvedValue(
      makePendingRegistration({ expiresAt: NOW }),
    );

    await expect(service.verifyEmail(input)).rejects.toMatchObject({ statusCode: 404 });
    expect(mockRepo.claimPendingRegistrationAttempt).not.toHaveBeenCalled();
  });

  it("claims an attempt before rejecting an incorrect code", async () => {
    arrangeVerifiableRegistration({ attempts: 2 });

    await expect(
      service.verifyEmail({ registrationToken: REGISTRATION_TOKEN, otp: WRONG_OTP }),
    ).rejects.toMatchObject({ statusCode: 400, message: "Invalid verification code" });
    expect(mockRepo.claimPendingRegistrationAttempt).toHaveBeenCalledTimes(1);
    expect(mockRepo.claimPendingRegistrationAttempt).toHaveBeenCalledWith(REGISTRATION_ID);
    expect(mockRepo.completePendingRegistration).not.toHaveBeenCalled();
    expect(mockRepo.createSession).not.toHaveBeenCalled();
  });

  it.each([
    ["EXHAUSTED", "Too many failed attempts"],
    ["EXPIRED", "expired. Please request a new one"],
  ] as const)(
    "rejects even a correct code with 400 when the attempt claim reports %s",
    async (status, expectedMessage) => {
      arrangeVerifiableRegistration();
      mockRepo.claimPendingRegistrationAttempt.mockResolvedValue({ status });

      await expect(service.verifyEmail(input)).rejects.toMatchObject({
        statusCode: 400,
        message: expect.stringContaining(expectedMessage),
      });
      expect(mockRepo.completePendingRegistration).not.toHaveBeenCalled();
    },
  );

  it("answers 404 when the sign-up expired or vanished between lookup and claim", async () => {
    arrangeVerifiableRegistration();
    mockRepo.claimPendingRegistrationAttempt.mockResolvedValue({ status: "NOT_FOUND" });

    await expect(service.verifyEmail(input)).rejects.toMatchObject({ statusCode: 404 });
    expect(mockRepo.completePendingRegistration).not.toHaveBeenCalled();
  });

  it("treats the atomic claim as authoritative over a stale in-memory attempt count", async () => {
    // Snapshot says 0 attempts used, but concurrent requests exhausted the budget.
    arrangeVerifiableRegistration({ attempts: 0 });
    mockRepo.claimPendingRegistrationAttempt.mockResolvedValue({ status: "EXHAUSTED" });

    await expect(service.verifyEmail(input)).rejects.toMatchObject({
      message: expect.stringContaining("Too many failed attempts"),
    });
    expect(mockRepo.completePendingRegistration).not.toHaveBeenCalled();
  });

  it("claims first, completes with the stored code hash, then signs the new user in", async () => {
    arrangeVerifiableRegistration({ attempts: 4, maxAttempts: 5 });

    const result = await service.verifyEmail(input, META);

    expect(mockRepo.completePendingRegistration).toHaveBeenCalledTimes(1);
    expect(mockRepo.completePendingRegistration).toHaveBeenCalledWith(
      REGISTRATION_ID,
      hashOTP(VALID_OTP, "email-verification"),
    );
    expect(mockRepo.claimPendingRegistrationAttempt.mock.invocationCallOrder[0]!).toBeLessThan(
      mockRepo.completePendingRegistration.mock.invocationCallOrder[0]!,
    );

    // Same result as login: tokens for the new user, and one persisted session
    expect(result.user).toEqual({ id: USER_ID, email: EMAIL, name: "Test User" });
    expect(verifyAccessToken(result.accessToken).userId).toBe(USER_ID);
    expect(verifyRefreshToken(result.refreshToken)).toEqual({ userId: USER_ID });
    expect(result.refreshTokenExpiresAt).toEqual(new Date(NOW.getTime() + 7 * DAY));

    expect(mockRepo.createSession).toHaveBeenCalledTimes(1);
    expect(mockRepo.createSession.mock.calls[0]![0]).toEqual({
      userId: USER_ID,
      tokenHash: hashToken(result.refreshToken),
      userAgent: META.userAgent,
      ipAddress: META.ipAddress,
      expiresAt: result.refreshTokenExpiresAt,
    });
    expect(mockEmail.sendVerificationOTP).not.toHaveBeenCalled();
  });

  it("signs the access token with the completed user's tokenVersion (upgraded legacy account)", async () => {
    arrangeVerifiableRegistration();
    mockRepo.completePendingRegistration.mockResolvedValue({
      status: "COMPLETED",
      user: { id: USER_ID, email: EMAIL, name: "Test User", tokenVersion: 3 },
    });

    const result = await service.verifyEmail(input);

    expect(verifyAccessToken(result.accessToken).tv).toBe(3);
  });

  it("rejects with 400 when the code was rotated or the sign-up completed concurrently", async () => {
    arrangeVerifiableRegistration();
    mockRepo.completePendingRegistration.mockResolvedValue({ status: "CODE_UNAVAILABLE" });

    const result = service.verifyEmail(input);
    await expect(result).rejects.toBeInstanceOf(BadRequestError);
    await expect(result).rejects.toMatchObject({
      message: expect.stringContaining("already been used"),
    });
    expect(mockRepo.createSession).not.toHaveBeenCalled();
  });

  it("rejects with 409 when another sign-up for the email created the account first", async () => {
    arrangeVerifiableRegistration();
    mockRepo.completePendingRegistration.mockResolvedValue({ status: "ACCOUNT_EXISTS" });

    const result = service.verifyEmail(input);
    await expect(result).rejects.toBeInstanceOf(ConflictError);
    await expect(result).rejects.toMatchObject({ statusCode: 409 });
    expect(mockRepo.createSession).not.toHaveBeenCalled();
  });
});

// ─── resetPassword ───────────────────────────────────────────────────────────

describe("AuthService.resetPassword", () => {
  const input = { email: EMAIL, otp: VALID_OTP, newPassword: NEW_PASSWORD };
  const GENERIC = "Invalid or expired verification code";

  it("rejects an unknown email with the generic message", async () => {
    mockRepo.findUserWithLatestPasswordReset.mockResolvedValue(null);

    await expect(service.resetPassword(input)).rejects.toMatchObject({
      statusCode: 400,
      message: GENERIC,
    });
    expect(mockRepo.findUserWithLatestPasswordReset).toHaveBeenCalledWith(EMAIL);
    expect(mockRepo.claimPasswordResetAttempt).not.toHaveBeenCalled();
    expect(mockRepo.completePasswordReset).not.toHaveBeenCalled();
  });

  it("rejects a known user with no active reset code using the same generic message", async () => {
    mockRepo.findUserWithLatestPasswordReset.mockResolvedValue(userWithResets([]));

    await expect(service.resetPassword(input)).rejects.toMatchObject({
      statusCode: 400,
      message: GENERIC,
    });
    expect(mockRepo.claimPasswordResetAttempt).not.toHaveBeenCalled();
    expect(mockRepo.completePasswordReset).not.toHaveBeenCalled();
  });

  it.each([
    ["EXHAUSTED", "Too many failed attempts"],
    ["EXPIRED", "expired"],
    ["CONSUMED", "already been used"],
    ["NOT_FOUND", GENERIC],
  ] as const)(
    "rejects even a correct code when the attempt claim reports %s, leaving the password untouched",
    async (status, expectedMessage) => {
      mockRepo.findUserWithLatestPasswordReset.mockResolvedValue(userWithResets([makeReset()]));
      mockRepo.claimPasswordResetAttempt.mockResolvedValue({ status });

      await expect(service.resetPassword(input)).rejects.toMatchObject({
        statusCode: 400,
        message: expect.stringContaining(expectedMessage),
      });
      expect(mockRepo.completePasswordReset).not.toHaveBeenCalled();
    },
  );

  it("claims an attempt before rejecting an incorrect code, and leaves the password untouched", async () => {
    mockRepo.findUserWithLatestPasswordReset.mockResolvedValue(
      userWithResets([makeReset({ attempts: 1 })]),
    );
    mockRepo.claimPasswordResetAttempt.mockResolvedValue({ status: "CLAIMED" });

    await expect(
      service.resetPassword({ ...input, otp: WRONG_OTP }),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: "Invalid verification code",
    });
    expect(mockRepo.claimPasswordResetAttempt).toHaveBeenCalledTimes(1);
    expect(mockRepo.claimPasswordResetAttempt).toHaveBeenCalledWith(RESET_ID);
    expect(mockRepo.completePasswordReset).not.toHaveBeenCalled();
  });

  it("treats the atomic claim as authoritative over a stale in-memory attempt count", async () => {
    mockRepo.findUserWithLatestPasswordReset.mockResolvedValue(
      userWithResets([makeReset({ attempts: 0 })]),
    );
    mockRepo.claimPasswordResetAttempt.mockResolvedValue({ status: "EXHAUSTED" });

    await expect(service.resetPassword(input)).rejects.toMatchObject({
      message: expect.stringContaining("Too many failed attempts"),
    });
    expect(mockRepo.completePasswordReset).not.toHaveBeenCalled();
  });

  it("completes the reset with the submitted code hash and a bcrypt hash of the new password", async () => {
    mockRepo.findUserWithLatestPasswordReset.mockResolvedValue(
      userWithResets([makeReset({ attempts: 4, maxAttempts: 5 })]),
    );
    mockRepo.claimPasswordResetAttempt.mockResolvedValue({ status: "CLAIMED" });
    mockRepo.completePasswordReset.mockResolvedValue(true);

    await expect(service.resetPassword(input)).resolves.toEqual({
      message: "Password reset successfully. Please log in again.",
    });

    expect(mockRepo.completePasswordReset).toHaveBeenCalledTimes(1);
    const [userId, resetId, otpHash, storedHash] = mockRepo.completePasswordReset.mock.calls[0]!;
    expect(userId).toBe(USER_ID);
    expect(resetId).toBe(RESET_ID);
    expect(otpHash).toBe(hashOTP(VALID_OTP, "password-reset"));
    expect(storedHash).not.toBe(NEW_PASSWORD);
    expect(await comparePassword(NEW_PASSWORD, storedHash)).toBe(true);
    expect(mockRepo.claimPasswordResetAttempt.mock.invocationCallOrder[0]!).toBeLessThan(
      mockRepo.completePasswordReset.mock.invocationCallOrder[0]!,
    );
  });

  it("routes a successful reset through the atomic consume + update + revoke-all-sessions operation", async () => {
    mockRepo.findUserWithLatestPasswordReset.mockResolvedValue(userWithResets([makeReset()]));
    mockRepo.claimPasswordResetAttempt.mockResolvedValue({ status: "CLAIMED" });
    mockRepo.completePasswordReset.mockResolvedValue(true);

    await service.resetPassword(input);

    // completePasswordReset is the single transactional unit that consumes the code,
    // updates the hash and revokes every session. No partial path may be used instead.
    expect(mockRepo.completePasswordReset).toHaveBeenCalledTimes(1);
    expect(mockRepo.updatePasswordAndRevokeSessions).not.toHaveBeenCalled();
    expect(mockRepo.revokeAllUserSessions).not.toHaveBeenCalled();
    expect(mockEmail.sendPasswordResetOTP).not.toHaveBeenCalled();
  });

  it("rejects when the reset code was consumed or rotated concurrently (complete returns false)", async () => {
    mockRepo.findUserWithLatestPasswordReset.mockResolvedValue(userWithResets([makeReset()]));
    mockRepo.claimPasswordResetAttempt.mockResolvedValue({ status: "CLAIMED" });
    mockRepo.completePasswordReset.mockResolvedValue(false);

    await expect(service.resetPassword(input)).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining("already been used"),
    });
  });
});

// ─── SEC-04: access-token version ────────────────────────────────────────────

describe("AuthService — access-token revocation (SEC-04)", () => {
  const CURRENT_PASSWORD = "current-password";

  it("login signs the access token with the user's current tokenVersion", async () => {
    mockRepo.findUserByEmail.mockResolvedValue(
      makeUser({ passwordHash: await hashPassword(CURRENT_PASSWORD), tokenVersion: 3 }),
    );
    mockRepo.createSession.mockResolvedValue(makeSession("created"));

    const result = await service.login({ email: EMAIL, password: CURRENT_PASSWORD });

    expect(verifyAccessToken(result.accessToken).tv).toBe(3);
  });

  it("refresh signs the new access token with the session user's current tokenVersion", async () => {
    const oldToken = issueRefreshToken(MINUTE);
    mockRepo.findSessionByTokenHash.mockResolvedValue(
      makeSession(hashToken(oldToken), {}, makeUser({ tokenVersion: 5 })),
    );
    mockRepo.rotateSession.mockResolvedValue(makeSession("rotated"));

    const result = await service.refreshSession(oldToken);

    expect(verifyAccessToken(result.accessToken).tv).toBe(5);
  });

  describe("changePassword", () => {
    beforeEach(async () => {
      mockRepo.findUserPasswordHashById.mockResolvedValue({
        id: USER_ID,
        passwordHash: await hashPassword(CURRENT_PASSWORD),
      });
      mockRepo.updatePasswordAndRevokeSessions.mockResolvedValue(undefined);
    });

    it("revokes every session (with the version bump) in one repository call", async () => {
      await expect(
        service.changePassword(USER_ID, { currentPassword: CURRENT_PASSWORD, newPassword: NEW_PASSWORD }),
      ).resolves.toEqual({
        message: "Password changed successfully. Please log in again with your new password.",
      });
      expect(mockRepo.updatePasswordAndRevokeSessions).toHaveBeenCalledTimes(1);
    });

    it("changes nothing when the current password is wrong", async () => {
      await expect(
        service.changePassword(USER_ID, { currentPassword: "wrong", newPassword: NEW_PASSWORD }),
      ).rejects.toBeInstanceOf(BadRequestError);
      expect(mockRepo.updatePasswordAndRevokeSessions).not.toHaveBeenCalled();
    });

    it("fails when the revoking transaction fails", async () => {
      mockRepo.updatePasswordAndRevokeSessions.mockRejectedValueOnce(new Error("tx rolled back"));

      await expect(
        service.changePassword(USER_ID, { currentPassword: CURRENT_PASSWORD, newPassword: NEW_PASSWORD }),
      ).rejects.toThrow("tx rolled back");
    });
  });

  describe("refresh-token reuse detection", () => {
    it("revokes all sessions and answers 401 that clears the cookie", async () => {
      const token = issueRefreshToken(MINUTE);
      mockRepo.findSessionByTokenHash.mockResolvedValue(
        makeSession(hashToken(token), { revokedAt: new Date(NOW.getTime() - 16 * SECOND) }),
      );

      await expect(service.refreshSession(token)).rejects.toMatchObject({
        statusCode: 401,
        invalidatesCookie: true,
        message: expect.stringContaining("Refresh token reuse detected"),
      });
      expect(mockRepo.revokeAllUserSessions).toHaveBeenCalledWith(USER_ID);
    });

    it("does not revoke anything for reuse inside the grace window", async () => {
      const token = issueRefreshToken(MINUTE);
      mockRepo.findSessionByTokenHash.mockResolvedValue(
        makeSession(hashToken(token), { revokedAt: new Date(NOW.getTime() - 5 * SECOND) }),
      );

      await expect(service.refreshSession(token)).rejects.toBeInstanceOf(UnauthorizedError);
      expect(mockRepo.revokeAllUserSessions).not.toHaveBeenCalled();
    });
  });

  it("ordinary logout revokes only that session", async () => {
    const token = issueRefreshToken(MINUTE);
    mockRepo.revokeSessionByTokenHash.mockResolvedValue({ count: 1 });

    await service.logout(token);

    expect(mockRepo.revokeSessionByTokenHash).toHaveBeenCalledWith(hashToken(token));
    expect(mockRepo.revokeAllUserSessions).not.toHaveBeenCalled();
    expect(mockRepo.updatePasswordAndRevokeSessions).not.toHaveBeenCalled();
  });
});

// ─── REL-01: best-effort email delivery after commit ─────────────────────────

describe("AuthService — best-effort email delivery (REL-01)", () => {
  const PASSWORD = "a-strong-password";
  const GENERIC_FORGOT =
    "If an account exists with this email, we have sent password reset instructions.";

  /** An SMTP-style failure whose message/response contain data that must never be logged. */
  function smtpError(otpHint: string) {
    return Object.assign(new Error(`550 rejected for ${EMAIL} (code ${otpHint})`), {
      code: "EENVELOPE",
      responseCode: 550,
      command: "RCPT TO",
      response: `550 5.1.1 <${EMAIL}> unknown; body <html>${otpHint}</html>`,
    });
  }

  let errorLog: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    errorLog = vi.spyOn(logger, "error").mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    errorLog.mockRestore();
  });

  describe("register", () => {
    it("returns the registration token even when the verification email is rejected", async () => {
      arrangeCreatedRegistration();
      mockEmail.sendVerificationOTP.mockRejectedValueOnce(smtpError("000000"));

      await expect(service.register({ email: EMAIL, password: PASSWORD })).resolves.toMatchObject({
        registrationToken: expect.any(String),
        email: EMAIL,
      });
      expect(mockRepo.createPendingRegistration).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(errorLog).toHaveBeenCalledTimes(1));
    });

    it("does not wait for a send that never settles", async () => {
      arrangeCreatedRegistration();
      mockEmail.sendVerificationOTP.mockReturnValueOnce(new Promise<void>(() => {}));

      await expect(service.register({ email: EMAIL, password: PASSWORD })).resolves.toMatchObject({
        email: EMAIL,
      });
      expect(mockEmail.sendVerificationOTP).toHaveBeenCalledTimes(1);
    });

    it("propagates a database failure and sends no email", async () => {
      mockRepo.findUserByEmail.mockResolvedValue(null);
      mockRepo.createPendingRegistration.mockRejectedValue(new Error("db down"));

      await expect(service.register({ email: EMAIL, password: PASSWORD })).rejects.toThrow("db down");
      expect(mockEmail.sendVerificationOTP).not.toHaveBeenCalled();
    });

    it("logs a failed send against the sign-up id: there is no user yet", async () => {
      arrangeCreatedRegistration();
      mockEmail.sendVerificationOTP.mockRejectedValueOnce(smtpError("555555"));

      await service.register({ email: EMAIL, password: PASSWORD });
      await vi.waitFor(() => expect(errorLog).toHaveBeenCalledTimes(1));

      const [fields] = errorLog.mock.calls[0]! as [Record<string, unknown>, string];
      expect(fields).toEqual({
        operation: "VERIFICATION_OTP",
        registrationId: REGISTRATION_ID,
        error: { name: "Error", code: "EENVELOPE", responseCode: 550, command: "RCPT TO" },
      });
      expect(JSON.stringify(errorLog.mock.calls)).not.toContain(EMAIL);
    });
  });

  describe("resendVerification", () => {
    const input = { registrationToken: REGISTRATION_TOKEN };

    it("returns the new countdowns when delivery is rejected", async () => {
      arrangeRotatedCode();
      mockEmail.sendVerificationOTP.mockRejectedValueOnce(smtpError("111111"));

      await expect(service.resendVerification(input)).resolves.toEqual({
        codeExpiresInSeconds: 600,
        resendAvailableInSeconds: 60,
      });
      await vi.waitFor(() => expect(errorLog).toHaveBeenCalledTimes(1));
    });

    it("does not wait for a send that never settles", async () => {
      arrangeRotatedCode();
      mockEmail.sendVerificationOTP.mockReturnValueOnce(new Promise<void>(() => {}));

      await expect(service.resendVerification(input)).resolves.toBeDefined();
    });

    it("propagates a rotation database failure and sends no email", async () => {
      mockRepo.rotatePendingRegistrationCode.mockRejectedValue(new Error("lock timeout"));

      await expect(service.resendVerification(input)).rejects.toThrow("lock timeout");
      expect(mockEmail.sendVerificationOTP).not.toHaveBeenCalled();
    });
  });

  describe("forgotPassword", () => {
    it("returns the generic response when delivery is rejected", async () => {
      mockRepo.findUserByEmail.mockResolvedValue(makeUser());
      mockRepo.issuePasswordResetOtp.mockResolvedValue({ status: "ISSUED" });
      mockEmail.sendPasswordResetOTP.mockRejectedValueOnce(smtpError("222222"));

      await expect(service.forgotPassword({ email: EMAIL })).resolves.toEqual({
        message: GENERIC_FORGOT,
      });
      await vi.waitFor(() => expect(errorLog).toHaveBeenCalledTimes(1));
    });

    it("gives registered (delivery failing) and unknown emails an identical response", async () => {
      mockRepo.findUserByEmail.mockResolvedValue(makeUser());
      mockRepo.issuePasswordResetOtp.mockResolvedValue({ status: "ISSUED" });
      mockEmail.sendPasswordResetOTP.mockRejectedValueOnce(smtpError("333333"));
      const registered = await service.forgotPassword({ email: EMAIL });

      mockRepo.findUserByEmail.mockResolvedValue(null);
      const unknown = await service.forgotPassword({ email: "nobody@example.com" });

      expect(registered).toEqual(unknown);
    });

    it("does not wait for a send that never settles", async () => {
      mockRepo.findUserByEmail.mockResolvedValue(makeUser());
      mockRepo.issuePasswordResetOtp.mockResolvedValue({ status: "ROTATED" });
      mockEmail.sendPasswordResetOTP.mockReturnValueOnce(new Promise<void>(() => {}));

      await expect(service.forgotPassword({ email: EMAIL })).resolves.toEqual({
        message: GENERIC_FORGOT,
      });
    });

    it("propagates an issuance database failure and sends no email", async () => {
      mockRepo.findUserByEmail.mockResolvedValue(makeUser());
      mockRepo.issuePasswordResetOtp.mockRejectedValue(new Error("lock timeout"));

      await expect(service.forgotPassword({ email: EMAIL })).rejects.toThrow("lock timeout");
      expect(mockEmail.sendPasswordResetOTP).not.toHaveBeenCalled();
    });

    it("sends nothing while locked or for an unknown email", async () => {
      mockRepo.findUserByEmail.mockResolvedValue(makeUser());
      mockRepo.issuePasswordResetOtp.mockResolvedValue({ status: "LOCKED" });
      await service.forgotPassword({ email: EMAIL });

      mockRepo.findUserByEmail.mockResolvedValue(null);
      await service.forgotPassword({ email: "nobody@example.com" });

      expect(mockEmail.sendPasswordResetOTP).not.toHaveBeenCalled();
    });
  });

  describe("failure logging", () => {
    it("logs only operation, userId and safe error fields — never the OTP, recipient, body or credentials", async () => {
      mockRepo.findUserByEmail.mockResolvedValue(makeUser());
      mockRepo.issuePasswordResetOtp.mockResolvedValue({ status: "ISSUED" });
      mockEmail.sendPasswordResetOTP.mockImplementationOnce(async (_to, _name, otp) => {
        throw smtpError(otp);
      });

      await service.forgotPassword({ email: EMAIL });
      await vi.waitFor(() => expect(errorLog).toHaveBeenCalledTimes(1));

      const sentOtp = mockEmail.sendPasswordResetOTP.mock.calls[0]![2];
      const [fields, message] = errorLog.mock.calls[0]! as [Record<string, unknown>, string];
      expect(fields).toEqual({
        operation: "PASSWORD_RESET_OTP",
        userId: USER_ID,
        error: { name: "Error", code: "EENVELOPE", responseCode: 550, command: "RCPT TO" },
      });
      expect(message).toBe("Email delivery failed after a committed operation");

      const logged = JSON.stringify(errorLog.mock.calls);
      expect(logged).not.toContain(sentOtp);
      expect(logged).not.toContain(EMAIL);
      expect(logged).not.toContain("<html>");
    });

    it("also contains a send function that throws synchronously", async () => {
      arrangeRotatedCode();
      mockEmail.sendVerificationOTP.mockImplementationOnce(() => {
        throw smtpError("444444");
      });

      await expect(
        service.resendVerification({ registrationToken: REGISTRATION_TOKEN }),
      ).resolves.toBeDefined();
      expect(errorLog).toHaveBeenCalledTimes(1);
    });
  });
});

// ─── SEC-05: 72-byte bcrypt limit, legacy long passwords ─────────────────────

describe("AuthService — bcrypt 72-byte limit (SEC-05)", () => {
  /** 91 UTF-8 bytes: longer than bcrypt's limit, as some pre-SEC-05 accounts may be. */
  const LEGACY_LONG_PASSWORD = "k".repeat(72) + "-legacy-long-suffix";
  const TOO_LONG_NEW_PASSWORD = "n".repeat(73);
  let legacyHash: string;

  beforeEach(async () => {
    // Created the way accounts were hashed before SEC-05 (no length check)
    legacyHash ??= await bcrypt.hash(LEGACY_LONG_PASSWORD, 10);
  });

  it("an existing account with a legacy long password can still log in", async () => {
    mockRepo.findUserByEmail.mockResolvedValue(makeUser({ passwordHash: legacyHash }));
    mockRepo.createSession.mockResolvedValue(makeSession("created"));

    const result = await service.login({ email: EMAIL, password: LEGACY_LONG_PASSWORD });

    expect(verifyAccessToken(result.accessToken).userId).toBe(USER_ID);
    expect(mockRepo.createSession).toHaveBeenCalledTimes(1);
  });

  it("an existing account with a long current password can change to a password of at most 72 bytes", async () => {
    mockRepo.findUserPasswordHashById.mockResolvedValue({ id: USER_ID, passwordHash: legacyHash });
    mockRepo.updatePasswordAndRevokeSessions.mockResolvedValue(undefined);
    const newPassword = "s".repeat(72);

    await expect(
      service.changePassword(USER_ID, { currentPassword: LEGACY_LONG_PASSWORD, newPassword }),
    ).resolves.toEqual({
      message: "Password changed successfully. Please log in again with your new password.",
    });

    const [, storedHash] = mockRepo.updatePasswordAndRevokeSessions.mock.calls[0]!;
    await expect(comparePassword(newPassword, storedHash)).resolves.toBe(true);
  });

  it("changePassword never stores a truncated hash for a new password over 72 bytes (backstop)", async () => {
    mockRepo.findUserPasswordHashById.mockResolvedValue({ id: USER_ID, passwordHash: legacyHash });

    await expect(
      service.changePassword(USER_ID, {
        currentPassword: LEGACY_LONG_PASSWORD,
        newPassword: TOO_LONG_NEW_PASSWORD,
      }),
    ).rejects.toBeInstanceOf(PasswordHashInputError);
    expect(mockRepo.updatePasswordAndRevokeSessions).not.toHaveBeenCalled();
  });

  it("resetPassword never stores a truncated hash for a new password over 72 bytes (backstop)", async () => {
    mockRepo.findUserWithLatestPasswordReset.mockResolvedValue(userWithResets([makeReset()]));
    mockRepo.claimPasswordResetAttempt.mockResolvedValue({ status: "CLAIMED" });

    await expect(
      service.resetPassword({ email: EMAIL, otp: VALID_OTP, newPassword: TOO_LONG_NEW_PASSWORD }),
    ).rejects.toBeInstanceOf(PasswordHashInputError);
    expect(mockRepo.completePasswordReset).not.toHaveBeenCalled();
  });

  it("register never stores a truncated hash for a password over 72 bytes (backstop)", async () => {
    mockRepo.findUserByEmail.mockResolvedValue(null);

    await expect(
      service.register({ email: EMAIL, password: TOO_LONG_NEW_PASSWORD }),
    ).rejects.toBeInstanceOf(PasswordHashInputError);
    expect(mockRepo.createPendingRegistration).not.toHaveBeenCalled();
  });
});

// ─── SEC-06: login timing must not reveal whether an account exists ──────────

describe("AuthService.login — equal bcrypt work for unknown emails (SEC-06)", () => {
  const PASSWORD = "correct-password";
  const WRONG_PASSWORD = "wrong-password";
  let storedHash: string;

  beforeEach(async () => {
    storedHash ??= await hashPassword(PASSWORD);
    mockRepo.createSession.mockResolvedValue(makeSession("created"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Captures the rejection so two failure paths can be compared field by field. */
  async function loginFailure(email: string, password: string) {
    const error = await service.login({ email, password }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(UnauthorizedError);
    const { statusCode, message } = error as UnauthorizedError;
    return { name: (error as Error).constructor.name, statusCode, message };
  }

  it("a nonexistent account performs exactly one bcrypt comparison, against a cost-10 dummy hash", async () => {
    mockRepo.findUserByEmail.mockResolvedValue(null);
    const compareSpy = vi.spyOn(bcrypt, "compare");

    await expect(service.login({ email: "nobody@example.com", password: WRONG_PASSWORD })).rejects
      .toMatchObject({ statusCode: 401, message: "Invalid email or password" });

    expect(compareSpy).toHaveBeenCalledTimes(1);
    const [candidate, hashUsed] = compareSpy.mock.calls[0]! as unknown as [string, string];
    expect(candidate).toBe(WRONG_PASSWORD);
    expect(hashUsed).toHaveLength(60);
    expect(bcrypt.getRounds(hashUsed)).toBe(10);
    expect(bcrypt.getRounds(hashUsed)).toBe(bcrypt.getRounds(storedHash));
    expect(hashUsed).not.toBe(storedHash);
    expect(mockRepo.createSession).not.toHaveBeenCalled();
  });

  it("an existing account with a wrong password still compares against its stored hash", async () => {
    mockRepo.findUserByEmail.mockResolvedValue(makeUser({ passwordHash: storedHash }));
    const compareSpy = vi.spyOn(bcrypt, "compare");

    await expect(service.login({ email: EMAIL, password: WRONG_PASSWORD })).rejects.toBeInstanceOf(
      UnauthorizedError,
    );

    expect(compareSpy).toHaveBeenCalledTimes(1);
    expect(compareSpy).toHaveBeenCalledWith(WRONG_PASSWORD, storedHash);
    expect(mockRepo.createSession).not.toHaveBeenCalled();
  });

  it("both failure paths return the same error class, status code and message", async () => {
    mockRepo.findUserByEmail.mockResolvedValueOnce(null);
    const unknownEmail = await loginFailure("nobody@example.com", WRONG_PASSWORD);

    mockRepo.findUserByEmail.mockResolvedValueOnce(makeUser({ passwordHash: storedHash }));
    const wrongPassword = await loginFailure(EMAIL, WRONG_PASSWORD);

    expect(unknownEmail).toEqual(wrongPassword);
    expect(unknownEmail).toEqual({
      name: "UnauthorizedError",
      statusCode: 401,
      message: "Invalid email or password",
    });
  });

  it("correct-password login still succeeds and creates a session", async () => {
    mockRepo.findUserByEmail.mockResolvedValue(makeUser({ passwordHash: storedHash }));

    const result = await service.login({ email: EMAIL, password: PASSWORD });

    expect(verifyAccessToken(result.accessToken).userId).toBe(USER_ID);
    expect(mockRepo.createSession).toHaveBeenCalledTimes(1);
  });

  it("an unverified account with a wrong password gets the same generic 401", async () => {
    mockRepo.findUserByEmail.mockResolvedValue(
      makeUser({ passwordHash: storedHash, isEmailVerified: false, verifiedAt: null }),
    );

    expect(await loginFailure(EMAIL, WRONG_PASSWORD)).toEqual({
      name: "UnauthorizedError",
      statusCode: 401,
      message: "Invalid email or password",
    });
  });

  it("a legacy unverified account with the correct password gets a 403 telling it to register again", async () => {
    mockRepo.findUserByEmail.mockResolvedValue(
      makeUser({ passwordHash: storedHash, isEmailVerified: false, verifiedAt: null }),
    );

    await expect(service.login({ email: EMAIL, password: PASSWORD })).rejects.toMatchObject({
      statusCode: 403,
      message: "Please finish signing up: register again with this email to get a new verification code.",
    });
    expect(mockRepo.createSession).not.toHaveBeenCalled();
  });
});

// ─── SEC-10: keyed HMAC OTP hashes ───────────────────────────────────────────

describe("AuthService — HMAC-SHA-256 OTP hashes (SEC-10)", () => {
  /** The pre-SEC-10 storage format: unkeyed SHA-256 of the code. */
  const legacyHash = (otp: string) => createHash("sha256").update(otp).digest("hex");

  describe("issuance persists HMAC hashes, never the legacy format", () => {
    it("register", async () => {
      arrangeCreatedRegistration();

      await service.register({ email: EMAIL, password: "a-strong-password" });

      const persisted = mockRepo.createPendingRegistration.mock.calls[0]![0];
      const sentOtp = mockEmail.sendVerificationOTP.mock.calls[0]![2];
      expect(persisted.otpHash).toBe(hashOTP(sentOtp, "email-verification"));
      expect(persisted.otpHash).not.toBe(legacyHash(sentOtp));
    });

    it("resend verification", async () => {
      arrangeRotatedCode();

      await service.resendVerification({ registrationToken: REGISTRATION_TOKEN });

      const [, otpHash] = mockRepo.rotatePendingRegistrationCode.mock.calls[0]!;
      const sentOtp = mockEmail.sendVerificationOTP.mock.calls[0]![2];
      expect(otpHash).toBe(hashOTP(sentOtp, "email-verification"));
      expect(otpHash).not.toBe(legacyHash(sentOtp));
    });

    it("forgot password", async () => {
      mockRepo.findUserByEmail.mockResolvedValue(makeUser());
      mockRepo.issuePasswordResetOtp.mockResolvedValue({ status: "ISSUED" });

      await service.forgotPassword({ email: EMAIL });

      const [, persisted] = mockRepo.issuePasswordResetOtp.mock.calls[0]!;
      const sentOtp = mockEmail.sendPasswordResetOTP.mock.calls[0]![2];
      expect(persisted.otpHash).toBe(hashOTP(sentOtp, "password-reset"));
      expect(persisted.otpHash).not.toBe(legacyHash(sentOtp));
    });
  });

  describe("verifyEmail", () => {
    const input = { registrationToken: REGISTRATION_TOKEN, otp: VALID_OTP };

    it("verifies an HMAC record and completes it with the stored hash", async () => {
      const stored = hashOTP(VALID_OTP, "email-verification");
      arrangeVerifiableRegistration({ otpHash: stored });

      await expect(service.verifyEmail(input)).resolves.toMatchObject({
        user: { id: USER_ID },
      });
      expect(mockRepo.completePendingRegistration).toHaveBeenCalledWith(REGISTRATION_ID, stored);
    });

    it("rejects a code hashed for the password-reset purpose, after claiming one attempt", async () => {
      arrangeVerifiableRegistration({ otpHash: hashOTP(VALID_OTP, "password-reset") });

      await expect(service.verifyEmail(input)).rejects.toMatchObject({
        message: "Invalid verification code",
      });
      expect(mockRepo.claimPendingRegistrationAttempt).toHaveBeenCalledTimes(1);
      expect(mockRepo.completePendingRegistration).not.toHaveBeenCalled();
    });

    it("rejects an unkeyed SHA-256 hash even for the correct code, after claiming one attempt", async () => {
      arrangeVerifiableRegistration({ otpHash: legacyHash(VALID_OTP) });

      await expect(service.verifyEmail(input)).rejects.toMatchObject({
        message: "Invalid verification code",
      });
      expect(mockRepo.claimPendingRegistrationAttempt).toHaveBeenCalledTimes(1);
      expect(mockRepo.completePendingRegistration).not.toHaveBeenCalled();
    });
  });

  describe("resetPassword", () => {
    const input = { email: EMAIL, otp: VALID_OTP, newPassword: NEW_PASSWORD };

    beforeEach(() => {
      mockRepo.claimPasswordResetAttempt.mockResolvedValue({ status: "CLAIMED" });
    });

    it("resets with an HMAC record and completes it with the stored hash", async () => {
      const stored = hashOTP(VALID_OTP, "password-reset");
      mockRepo.findUserWithLatestPasswordReset.mockResolvedValue(
        userWithResets([makeReset({ otpHash: stored })]),
      );
      mockRepo.completePasswordReset.mockResolvedValue(true);

      await expect(service.resetPassword(input)).resolves.toEqual({
        message: "Password reset successfully. Please log in again.",
      });
      expect(mockRepo.completePasswordReset.mock.calls[0]![2]).toBe(stored);
    });

    it("rejects a code hashed for the email-verification purpose, after claiming one attempt", async () => {
      mockRepo.findUserWithLatestPasswordReset.mockResolvedValue(
        userWithResets([makeReset({ otpHash: hashOTP(VALID_OTP, "email-verification") })]),
      );

      await expect(service.resetPassword(input)).rejects.toMatchObject({
        message: "Invalid verification code",
      });
      expect(mockRepo.claimPasswordResetAttempt).toHaveBeenCalledTimes(1);
      expect(mockRepo.completePasswordReset).not.toHaveBeenCalled();
    });

    it("rejects a legacy SHA-256 record even for the correct code, after claiming one attempt", async () => {
      mockRepo.findUserWithLatestPasswordReset.mockResolvedValue(
        userWithResets([makeReset({ otpHash: legacyHash(VALID_OTP) })]),
      );

      await expect(service.resetPassword(input)).rejects.toMatchObject({
        message: "Invalid verification code",
      });
      expect(mockRepo.claimPasswordResetAttempt).toHaveBeenCalledTimes(1);
      expect(mockRepo.completePasswordReset).not.toHaveBeenCalled();
    });

    it("a wrong code against a legacy record uses up exactly one attempt", async () => {
      mockRepo.findUserWithLatestPasswordReset.mockResolvedValue(
        userWithResets([makeReset({ otpHash: legacyHash(VALID_OTP) })]),
      );

      await expect(service.resetPassword({ ...input, otp: WRONG_OTP })).rejects.toMatchObject({
        message: "Invalid verification code",
      });
      expect(mockRepo.claimPasswordResetAttempt).toHaveBeenCalledTimes(1);
      expect(mockRepo.completePasswordReset).not.toHaveBeenCalled();
    });

    it("rejects when the code was rotated concurrently (completion matches no row)", async () => {
      mockRepo.findUserWithLatestPasswordReset.mockResolvedValue(userWithResets([makeReset()]));
      mockRepo.completePasswordReset.mockResolvedValue(false);

      await expect(service.resetPassword(input)).rejects.toMatchObject({
        message: expect.stringContaining("already been used"),
      });
    });
  });
});
