import type { AiService, AiTask, GenerateRequest, GenerateResult } from './shared';

/** Binding Workers AI minimal (le vrai type `Ai` de @cloudflare/workers-types est compatible). */
export interface AiBinding {
  run(model: string, input: unknown, options?: unknown): Promise<unknown>;
}

/** KV minimal (le vrai `KVNamespace` est compatible). */
export interface KvLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

/**
 * Sous-ensemble des Bindings (IA-1, env.ts) dont la couche IA a besoin.
 * `Bindings` d'IA-1 est assignable à ce type par compatibilité structurelle : pas d'import de env.ts.
 */
export interface AiEnv {
  AI: AiBinding;
  CACHE?: KvLike;
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  FREELLM_BASE_URL?: string;
  FREELLM_API_KEY?: string;
  APP_ENV?: string;
}

/** Résultat enrichi : sous-type de GenerateResult, compatible avec le contrat. */
export interface GenerateResultEx extends GenerateResult {
  /** Identifiant de la ligne ai_logs écrite pour cet appel (si disponible). */
  logId?: string | null;
  /** true si la réponse vient du cache KV. */
  cached?: boolean;
}

/** Service IA enrichi : sous-type de AiService (le moteur peut n'utiliser que le contrat). */
export interface AiServiceEx extends AiService {
  generate(req: GenerateRequest): Promise<GenerateResultEx>;
  /** Complète une ligne ai_logs (hesitated, confidence, question) une fois la réponse évaluée. */
  updateLog(logId: string, patch: { hesitated?: boolean; confidence?: number; question?: string }): Promise<void>;
}

export type ProviderKind = string; // 'openai_compatible' | 'workers_ai' | … (extensible via le registre)

/** Une entrée de configuration de fournisseur (stockée dans app_settings, clé `ai_providers`). */
export interface ProviderConfig {
  name: string;
  kind: ProviderKind;
  model: string;
  /** Poids dans la rotation (>0). Plus c'est grand, plus il est choisi souvent. */
  weight: number;
  /** 0 = rotation principale ; 1+ = secours, utilisés seulement si le palier précédent a échoué. */
  tier: number;
  enabled: boolean;
  timeoutMs: number;
  /** Nouvelles tentatives sur la même cible pour les erreurs transitoires (5xx, timeout, réseau). */
  maxRetries: number;
  /** Optionnel : nom de variable d'environnement (AI_* ou FREELLM_*) portant l'URL de base / la clé. */
  baseUrlEnv?: string;
  apiKeyEnv?: string;
  /** Optionnel : limiter ce fournisseur à certaines tâches. */
  tasks?: AiTask[];
}

export interface ProviderRequest {
  task: AiTask;
  system: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
  json: boolean;
  maxTokens: number;
  temperature: number;
  signal: AbortSignal;
}

export interface ProviderCallResult {
  text: string;
  model: string;
  /** Quota restant annoncé par le fournisseur (en-têtes), si connu. */
  quotaRemaining?: number | null;
  quotaResetAt?: string | null;
}

export interface Provider {
  readonly name: string;
  readonly model: string;
  readonly tier: number;
  readonly weight: number;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly tasks?: AiTask[];
  generate(req: ProviderRequest): Promise<ProviderCallResult>;
}
