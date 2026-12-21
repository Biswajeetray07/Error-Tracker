/**
 * Auth Module Data Transfer Objects (DTOs)
 *
 * Defines the public contracts and response shapes returned by authentication endpoints.
 * Guarantees that internal database entities, password hashes, and OTP hashes never leak to the client.
 */

/**
 * Public representation of an authenticated user returned upon successful login.
 */
export interface AuthUserDTO {
  id: string;
  email: string;
  name: string | null;
}

/**
 * Transforms a user database record into a sanitized AuthUserDTO.
 */
export function toAuthUserDTO(user: {
  id: string;
  email: string;
  name: string | null;
}): AuthUserDTO {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
  };
}

/**
 * Response payload for POST /api/auth/register (201).
 * `registrationToken` identifies this sign-up in /verify and /resend-verification; the client
 * keeps it (e.g. across a page refresh) until the sign-up is verified or expires. The two
 * countdowns are in whole seconds, from the server's clock.
 */
export interface RegisterResponseDTO {
  registrationToken: string;
  email: string;
  codeExpiresInSeconds: number;
  resendAvailableInSeconds: number;
}

export function toRegisterResponseDTO(data: RegisterResponseDTO): RegisterResponseDTO {
  return {
    registrationToken: data.registrationToken,
    email: data.email,
    codeExpiresInSeconds: data.codeExpiresInSeconds,
    resendAvailableInSeconds: data.resendAvailableInSeconds,
  };
}

/**
 * Response payload for POST /api/auth/resend-verification: the new code's countdowns.
 */
export interface ResendVerificationResponseDTO {
  codeExpiresInSeconds: number;
  resendAvailableInSeconds: number;
}

export function toResendVerificationResponseDTO(
  data: ResendVerificationResponseDTO,
): ResendVerificationResponseDTO {
  return {
    codeExpiresInSeconds: data.codeExpiresInSeconds,
    resendAvailableInSeconds: data.resendAvailableInSeconds,
  };
}

/**
 * Response payload for POST /api/auth/login and POST /api/auth/verify (which signs in).
 * Note: Refresh token is excluded because it is delivered exclusively via an HttpOnly cookie.
 */
export interface LoginResponseDTO {
  accessToken: string;
  user: AuthUserDTO;
}

export function toLoginResponseDTO(
  accessToken: string,
  user: { id: string; email: string; name: string | null },
): LoginResponseDTO {
  return {
    accessToken,
    user: toAuthUserDTO(user),
  };
}

/**
 * Internal result from AuthService.login / verifyEmail before the controller separates
 * the HttpOnly cookie (refreshToken) from the response body (accessToken + user).
 */
export interface LoginResult {
  accessToken: string;
  refreshToken: string;
  /** Equals the refresh JWT's `exp` and the persisted Session.expiresAt. */
  refreshTokenExpiresAt: Date;
  user: AuthUserDTO;
}

export function toLoginResult(
  accessToken: string,
  refreshToken: string,
  user: { id: string; email: string; name: string | null },
  refreshTokenExpiresAt: Date,
): LoginResult {
  return {
    accessToken,
    refreshToken,
    refreshTokenExpiresAt,
    user: toAuthUserDTO(user),
  };
}

/**
 * Response payload for POST /api/auth/refresh.
 * Note: Rotated refresh token is delivered via an HttpOnly cookie.
 */
export interface RefreshTokenResponseDTO {
  accessToken: string;
}

export function toRefreshTokenResponseDTO(
  accessToken: string,
): RefreshTokenResponseDTO {
  return {
    accessToken,
  };
}

/**
 * Internal result from AuthService.refreshSession before the controller separates
 * the HttpOnly cookie (refreshToken) from the response body (accessToken).
 */
export interface RefreshSessionResult {
  accessToken: string;
  refreshToken: string;
  /** Equals the rotated refresh JWT's `exp` and the new Session.expiresAt. */
  refreshTokenExpiresAt: Date;
}

export function toRefreshSessionResult(
  accessToken: string,
  refreshToken: string,
  refreshTokenExpiresAt: Date,
): RefreshSessionResult {
  return {
    accessToken,
    refreshToken,
    refreshTokenExpiresAt,
  };
}

/**
 * Generic message response payload for status and action endpoints:
 * - /api/auth/logout
 * - /api/auth/forgot-password
 * - /api/auth/reset-password
 * - /api/auth/change-password
 */
export interface AuthMessageDTO {
  message: string;
}

export function toAuthMessageDTO(message: string): AuthMessageDTO {
  return {
    message,
  };
}
