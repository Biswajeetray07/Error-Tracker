import { createContext, useContext } from "react";
import type { User } from "../lib/types";

export interface AuthValue {
  /** null = not logged in */
  user: User | null;
  /** true until we know whether a session cookie is valid */
  checking: boolean;
  login(email: string, password: string): Promise<void>;
  signup(name: string, email: string, password: string): Promise<void>;
  logout(): Promise<void>;
}

export const AuthContext = createContext<AuthValue | null>(null);

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth() must be used inside <AuthProvider>");
  return value;
}
