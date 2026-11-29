import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, errorMessage } from "../lib/api";
import type { Summary } from "../lib/types";

interface Value { summary: Summary | null; error: string | null; loading: boolean; reload: () => void }
const Ctx = createContext<Value>({ summary: null, error: null, loading: true, reload: () => {} });
export const useSummary = () => useContext(Ctx);

/** Chiffres de l'accueil + pastilles de la navigation. Rafraîchi chaque minute tant que l'écran est visible. */
export function SummaryProvider({ children }: { children: ReactNode }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(() => {
    api.get<Summary>("/summary").then((s) => { setSummary(s); setError(null); }, (e) => setError(errorMessage(e))).finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    reload();
    const t = setInterval(() => { if (document.visibilityState === "visible") reload(); }, 60_000);
    return () => clearInterval(t);
  }, [reload]);

  const value = useMemo(() => ({ summary, error, loading, reload }), [summary, error, loading, reload]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
