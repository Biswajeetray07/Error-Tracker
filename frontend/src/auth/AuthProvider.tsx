import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, refreshAccessToken, setAccessToken, setUnauthorizedHandler } from "../lib/api";
import type { PendingSignup, User } from "../lib/types";
import { AuthContext, type AuthValue } from "./context";

/**
 * Who is signed in. On load, the httpOnly refresh cookie (if any) is traded for an access token,
 * then GET /api/auth/me says who it is. The access token lives only in memory (lib/api.ts).
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    // Signed out meanwhile (expired, revoked, or password changed on another device)
    setUnauthorizedHandler(() => {
      setAccessToken(null);
      setUser(null);
    });
    void (async () => {
      try {
        if (await refreshAccessToken()) setUser((await api<{ user: User }>("/api/auth/me")).user);
      } catch {
        setUser(null);
      } finally {
        setChecking(false);
      }
    })();
  }, []);

  const value = useMemo<AuthValue>(() => {
    const signedIn = async (res: { accessToken: string; user: User }) => {
      setAccessToken(res.accessToken);
      // /me adds the role (admin or not), which the login answer does not carry
      const me = await api<{ user: User }>("/api/auth/me").catch(() => null);
      setUser(me?.user ?? res.user);
    };
    return {
      user,
      checking,
      async login(email, password) {
        await signedIn(await api<{ accessToken: string; user: User }>("/api/auth/login", { body: { email, password } }));
      },
      register(name, email, password) {
        return api<PendingSignup>("/api/auth/register", { body: { name: name.trim() || undefined, email, password } });
      },
      async verify(registrationToken, otp) {
        await signedIn(await api<{ accessToken: string; user: User }>("/api/auth/verify", { body: { registrationToken, otp } }));
      },
      async logout() {
        await api("/api/auth/logout", { method: "POST" }).catch(() => {});
        setAccessToken(null);
        setUser(null);
      },
      signedOut() {
        setAccessToken(null);
        setUser(null);
      },
    };
  }, [user, checking]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
