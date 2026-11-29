import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY;

/** Faux quand les variables publiques ne sont pas renseignées : l'application affiche alors un écran d'aide au lieu de planter. */
export const isSupabaseConfigured = Boolean(url && anon);
export const authPhoneEnabled = import.meta.env.VITE_AUTH_PHONE_ENABLED === "true";

// Seule la clé « anon » (publique) est utilisée ici. La clé service-role n'existe que côté API.
export const supabase = createClient(url || "http://localhost:54321", anon || "cle-absente", {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});
