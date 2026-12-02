/**
 * Bindings Cloudflare Workers + variables Hono (IA-1).
 *
 * Les NOMS ci-dessous sont figés par le contrat commun : ne pas renommer.
 * Les secrets se définissent avec `wrangler secret put <NOM>` (prod) ou `.dev.vars` (local).
 * Seules les valeurs non secrètes sont dans `wrangler.toml` ([vars]).
 */
import type { IncomingJob } from '@template/shared';

export interface Bindings {
  // --- Supabase ---
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  /** SECRET. Contourne la RLS : uniquement côté serveur, filtrer par business_id du JWT. */
  SUPABASE_SERVICE_ROLE_KEY: string;

  // --- Zernio (WhatsApp) ---
  ZERNIO_API_KEY: string;
  ZERNIO_WEBHOOK_SECRET: string;

  // --- Fournisseur LLM compatible OpenAI (couche IA, IA-3) ---
  FREELLM_BASE_URL: string;
  FREELLM_API_KEY: string;

  // --- Exploitation ---
  /** 'dev' | 'prod' (valeur libre : ne jamais en dépendre pour la sécurité). */
  APP_ENV: string;
  /** Origine autorisée par CORS (URL du dashboard). */
  CORS_ORIGIN: string;
  /** URL publique du dashboard (liens dans les messages). */
  PUBLIC_DASHBOARD_URL: string;
  /**
   * UUID de l'entreprise servie par CE déploiement (1 déploiement = 1 client). Défini par
   * scripts/new-client dans wrangler.toml ([vars], non secret). Quand il est défini, toute requête
   * (JWT, webhook, API publique) est confinée à cette entreprise. Absent = déploiement multi-entreprises
   * (console d'administration de la plateforme).
   */
  BUSINESS_ID?: string;

  // --- Bindings Cloudflare ---
  /** Queue des messages WhatsApp entrants (producteur : webhook IA-2, consommateur : engine/queue.ts). */
  INCOMING_MESSAGES: Queue<IncomingJob>;
  /** Workers AI (transcription, embeddings...). */
  AI: Ai;
  /** KV : rate limiting, caches courts. */
  CACHE: KVNamespace;
  /** Fichiers statiques du client (site vitrine à la racine, tableau de bord sous /admin/). */
  ASSETS?: Fetcher;
  /** R2 optionnel. Par défaut on utilise Supabase Storage ; ne pas dépendre de ce binding. */
  IMAGES?: R2Bucket;
}

/** Alias : certains fichiers du socle importent `Env`. */
export type Env = Bindings;

/** Variables posées sur le contexte Hono par les middlewares d'auth (`c.var.*`). */
export interface Variables {
  /** Posé par requireAuth / requireBusiness. */
  userId: string;
  /** Posé par requireBusiness UNIQUEMENT. Toujours issu de la base via le JWT, jamais du client. */
  businessId: string;
  /** Rôle de l'utilisateur DANS cette entreprise (business_users). Posé par requireBusiness. */
  businessRole: import('./db/businesses').BusinessRole;
  /** JWT brut de l'utilisateur (pour un client Supabase soumis à la RLS). */
  accessToken: string;
  /** Claims vérifiés du JWT. */
  jwtClaims: import('./auth/jwt').VerifiedClaims;
}

/** Type d'environnement Hono : `new Hono<AppEnv>()`. */
export type AppEnv = {
  Bindings: Bindings;
  Variables: Variables;
};
