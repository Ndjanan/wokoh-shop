/**
 * Clients Supabase (IA-1).
 *
 *  - getSupabaseAdmin(env)        : clé service_role. Contourne la RLS. SERVEUR UNIQUEMENT.
 *                                   Toute requête doit filtrer par le business_id du JWT.
 *  - getSupabaseForUser(env, jwt) : clé anon + JWT de l'utilisateur. La RLS s'applique.
 *
 * Aucune session n'est persistée (Workers = sans état).
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Bindings } from '../env';

type AdminEnv = Pick<Bindings, 'SUPABASE_URL' | 'SUPABASE_SERVICE_ROLE_KEY'>;
type UserEnv = Pick<Bindings, 'SUPABASE_URL' | 'SUPABASE_ANON_KEY'>;

const AUTH_OPTIONS = {
  persistSession: false,
  autoRefreshToken: false,
  detectSessionInUrl: false
} as const;

// Un client par isolate : l'objet `env` est le même pour toutes les requêtes d'un isolate.
const adminCache = new WeakMap<object, SupabaseClient>();

export function getSupabaseAdmin(env: AdminEnv): SupabaseClient {
  const cached = adminCache.get(env);
  if (cached) return cached;
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Configuration Supabase manquante (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY).');
  }
  const client = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: AUTH_OPTIONS });
  adminCache.set(env, client);
  return client;
}

/** Client soumis à la RLS, agissant « en tant que » l'utilisateur du JWT. Un client par requête. */
export function getSupabaseForUser(env: UserEnv, accessToken: string): SupabaseClient {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
    throw new Error('Configuration Supabase manquante (SUPABASE_URL / SUPABASE_ANON_KEY).');
  }
  return createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: AUTH_OPTIONS,
    global: { headers: { Authorization: `Bearer ${accessToken}` } }
  });
}
