import type { Session } from "@supabase/supabase-js";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, errorMessage } from "../lib/api";
import { supabase } from "../lib/supabase";
import type { Me } from "../lib/types";

export interface AuthValue {
  session: Session | null;
  /** Vrai tant qu'on ne sait pas encore si la personne est connectée. */
  loading: boolean;
  me: Me | null;
  meError: string | null;
  refreshMe: () => Promise<Me | null>;
  signOut: () => Promise<void>;
}
export const AuthContext = createContext<AuthValue | null>(null);
export function useAuth(): AuthValue {
  const v = useContext(AuthContext);
  if (!v) throw new Error("useAuth doit être utilisé dans <AuthProvider>");
  return v;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState<Me | null>(null);
  const [meError, setMeError] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setLoading(false); });
    const { data: sub } = supabase.auth.onAuthStateChange((_evt, s) => { setSession(s); if (!s) setMe(null); });
    return () => sub.subscription.unsubscribe();
  }, []);

  const refreshMe = useCallback(async () => {
    try {
      const data = await api.get<Me>("/me");
      setMe(data); setMeError(null);
      return data;
    } catch (e) { setMeError(errorMessage(e)); return null; }
  }, []);

  const userId = session?.user.id;
  useEffect(() => { if (userId) void refreshMe(); }, [userId, refreshMe]);

  const signOut = useCallback(async () => { await supabase.auth.signOut(); setMe(null); }, []);
  const value = useMemo(() => ({ session, loading, me, meError, refreshMe, signOut }), [session, loading, me, meError, refreshMe, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
