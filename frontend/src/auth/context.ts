import { createContext, useContext } from "react";
import type { PendingSignup, User } from "../lib/types";

export interface AuthValue {
  /** null = not signed in */
  user: User | null;
  /** true until we know whether the refresh cookie still signs us in */
  checking: boolean;
  login(email: string, password: string): Promise<void>;
  /** Step 1 of sign-up: emails a code (no account yet) */
  register(name: string, email: string, password: string): Promise<PendingSignup>;
  /** Step 2 of sign-up: the emailed code creates the account and signs in */
  verify(registrationToken: string, otp: string): Promise<void>;
  logout(): Promise<void>;
  /** Forget the sign-in in this tab (after a password change, which signs out every device) */
  signedOut(): void;
}

export const AuthContext = createContext<AuthValue | null>(null);

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth() must be used inside <AuthProvider>");
  return value;
}
