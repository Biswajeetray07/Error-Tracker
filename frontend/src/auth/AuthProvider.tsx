import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, setUnauthorizedHandler } from "../lib/api";
import type { User } from "../lib/types";
import { AuthContext, type AuthValue } from "./context";

/**
 * Who is logged in. The session itself is an httpOnly cookie set by the
 * backend: JavaScript cannot read it, so we ask GET /api/auth/me once on load.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    // Session expired while using the app: back to the login page
    setUnauthorizedHandler(() => setUser(null));
    api<{ user: User }>("/api/auth/me").then(
      (res) => {
        setUser(res.user);
        setChecking(false);
      },
      () => {
        setUser(null);
        setChecking(false);
      },
    );
  }, []);

  const value = useMemo<AuthValue>(
    () => ({
      user,
      checking,
      async login(email, password) {
        const res = await api<{ user: User }>("/api/auth/login", { body: { email, password } });
        setUser(res.user);
      },
      async signup(name, email, password) {
        const res = await api<{ user: User }>("/api/auth/signup", { body: { name, email, password } });
        setUser(res.user);
      },
      async logout() {
        await api("/api/auth/logout", { method: "POST" }).catch(() => {});
        setUser(null);
      },
    }),
    [user, checking],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
