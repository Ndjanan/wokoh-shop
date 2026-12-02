import type { AiStore } from './store';
import type { AiTask } from './shared';
import type { ProviderConfig } from './types';

/** Modèles Workers AI (noms vérifiés dans le catalogue Cloudflare, août 2026). Surchargeables via app_settings. */
export interface WorkersModels {
  stt: string;
  vision: string[];      // essayés dans l'ordre
  embed: string;         // doit sortir 1024 dimensions (colonne vector(1024))
  enhance: string;
  enhanceMode: 'generative' | 'off';
}

export const DEFAULT_WORKERS_MODELS: WorkersModels = {
  stt: '@cf/openai/whisper-large-v3-turbo',
  vision: ['@cf/mistralai/mistral-small-3.1-24b-instruct', '@cf/meta/llama-4-scout-17b-16e-instruct'],
  embed: '@cf/baai/bge-m3',
  enhance: '@cf/black-forest-labs/flux-2-klein-4b',
  enhanceMode: 'generative'
};

/**
 * Fournisseurs de texte par défaut. Changer d'ordre, de poids, de modèle ou ajouter un fournisseur
 * = modifier la ligne app_settings `ai_providers`, sans toucher au code métier.
 */
export const DEFAULT_PROVIDERS: ProviderConfig[] = [
  {
    // Désactivé par défaut : le modèle de base est Workers AI (ci-dessous, sans compte ni clé externes).
    // Pour ajouter un fournisseur compatible OpenAI : enabled: true + secrets FREELLM_BASE_URL / FREELLM_API_KEY.
    name: 'freellm', kind: 'openai_compatible', model: 'auto', // À VÉRIFIER (doc freellm) : alias de modèle
    weight: 1, tier: 0, enabled: false, timeoutMs: 12000, maxRetries: 1
  },
  {
    name: 'workers-ai-llama', kind: 'workers_ai', model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    weight: 1, tier: 0, enabled: true, timeoutMs: 15000, maxRetries: 1
  },
  {
    name: 'workers-ai-mistral', kind: 'workers_ai', model: '@cf/mistralai/mistral-small-3.1-24b-instruct',
    weight: 1, tier: 1, enabled: true, timeoutMs: 15000, maxRetries: 0
  }
];

export interface AiConfig {
  search: { minScore: number; candidateMultiplier: number };
  cache: { enabled: boolean; maxInputChars: number; ttlSec: Partial<Record<AiTask, number>>; defaultTtlSec: number };
  limits: {
    totalBudgetMs: number;
    hardMaxTokens: number;
    maxTokensByTask: Record<AiTask, number>;
    retryBaseMs: number;
    retryMaxMs: number;
    breakerThreshold: number;
    breakerBaseOpenMs: number;
    breakerMaxOpenMs: number;
    quotaCooldownMs: number;
    authCooldownMs: number;
  };
  catalogImagesBucket: string;
  maxImagesDescribedPerItem: number;
}

export const DEFAULT_CONFIG: AiConfig = {
  search: { minScore: 0.5, candidateMultiplier: 3 },
  cache: {
    enabled: true,
    maxInputChars: 2500,
    // Économie de quotas : les tâches de classification se répètent beaucoup (fêtes) → TTL long.
    ttlSec: { intent: 6 * 3600, faq_match: 6 * 3600, summarize: 24 * 3600, answer: 3600, recommend: 3600 },
    defaultTtlSec: 1800
  },
  limits: {
    totalBudgetMs: 20000,
    hardMaxTokens: 700,
    maxTokensByTask: { intent: 80, faq_match: 120, answer: 350, recommend: 400, slot_filling: 200, summarize: 250 },
    retryBaseMs: 250,
    retryMaxMs: 2000,
    breakerThreshold: 3,
    breakerBaseOpenMs: 30_000,
    breakerMaxOpenMs: 5 * 60_000,
    quotaCooldownMs: 15 * 60_000,
    authCooldownMs: 10 * 60_000
  },
  catalogImagesBucket: 'catalog-images', // À VÉRIFIER : nom du bucket Supabase Storage (IA-1/IA-4)
  maxImagesDescribedPerItem: 3
};

export interface ResolvedSettings {
  providers: ProviderConfig[];
  workers: WorkersModels;
  config: AiConfig;
}

const num = (v: unknown, d: number, min = 0): number => (typeof v === 'number' && Number.isFinite(v) && v >= min ? v : d);
const str = (v: unknown, d: string): string => (typeof v === 'string' && v.trim() ? v.trim() : d);
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);

const ENV_NAME = /^(AI_|FREELLM_)[A-Z0-9_]+$/;

export function parseProviders(raw: unknown): ProviderConfig[] {
  if (!Array.isArray(raw)) return DEFAULT_PROVIDERS;
  const out: ProviderConfig[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const name = str(o.name, '');
    const kind = str(o.kind, '');
    const model = str(o.model, '');
    if (!name || !kind || !model || seen.has(name)) continue;
    seen.add(name);
    const baseUrlEnv = typeof o.baseUrlEnv === 'string' && ENV_NAME.test(o.baseUrlEnv) ? o.baseUrlEnv : undefined;
    const apiKeyEnv = typeof o.apiKeyEnv === 'string' && ENV_NAME.test(o.apiKeyEnv) ? o.apiKeyEnv : undefined;
    out.push({
      name, kind, model,
      weight: Math.max(0.01, num(o.weight, 1)),
      tier: Math.floor(num(o.tier, 0)),
      enabled: bool(o.enabled, true),
      timeoutMs: Math.min(60000, num(o.timeoutMs, 12000, 100)),
      maxRetries: Math.min(3, Math.floor(num(o.maxRetries, 1))),
      baseUrlEnv, apiKeyEnv,
      tasks: Array.isArray(o.tasks) ? (o.tasks.filter((t) => typeof t === 'string') as AiTask[]) : undefined
    });
  }
  return out.length ? out : DEFAULT_PROVIDERS;
}

export function parseConfig(raw: unknown): { config: AiConfig; workers: WorkersModels } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const d = DEFAULT_CONFIG;
  const l = (o.limits ?? {}) as Record<string, unknown>;
  const w = (o.workersModels ?? {}) as Record<string, unknown>;
  const maxTok = { ...d.limits.maxTokensByTask, ...((l.maxTokensByTask as Record<AiTask, number>) ?? {}) };
  return {
    config: {
      search: {
        minScore: num(o.search?.minScore, d.search.minScore),
        candidateMultiplier: Math.max(1, Math.floor(num(o.search?.candidateMultiplier, d.search.candidateMultiplier)))
      },
      cache: {
        enabled: bool(o.cache?.enabled, d.cache.enabled),
        maxInputChars: num(o.cache?.maxInputChars, d.cache.maxInputChars),
        ttlSec: { ...d.cache.ttlSec, ...((o.cache?.ttlSec as Partial<Record<AiTask, number>>) ?? {}) },
        defaultTtlSec: num(o.cache?.defaultTtlSec, d.cache.defaultTtlSec)
      },
      limits: {
        totalBudgetMs: num(l.totalBudgetMs, d.limits.totalBudgetMs, 1000),
        hardMaxTokens: num(l.hardMaxTokens, d.limits.hardMaxTokens, 16),
        maxTokensByTask: maxTok,
        retryBaseMs: num(l.retryBaseMs, d.limits.retryBaseMs),
        retryMaxMs: num(l.retryMaxMs, d.limits.retryMaxMs),
        breakerThreshold: Math.max(1, Math.floor(num(l.breakerThreshold, d.limits.breakerThreshold))),
        breakerBaseOpenMs: num(l.breakerBaseOpenMs, d.limits.breakerBaseOpenMs),
        breakerMaxOpenMs: num(l.breakerMaxOpenMs, d.limits.breakerMaxOpenMs),
        quotaCooldownMs: num(l.quotaCooldownMs, d.limits.quotaCooldownMs),
        authCooldownMs: num(l.authCooldownMs, d.limits.authCooldownMs)
      },
      catalogImagesBucket: str(o.catalogImagesBucket, d.catalogImagesBucket),
      maxImagesDescribedPerItem: Math.max(0, Math.floor(num(o.maxImagesDescribedPerItem, d.maxImagesDescribedPerItem)))
    },
    workers: {
      stt: str(w.stt, DEFAULT_WORKERS_MODELS.stt),
      vision: Array.isArray(w.vision) && w.vision.length ? (w.vision.filter((m) => typeof m === 'string') as string[]) : DEFAULT_WORKERS_MODELS.vision,
      embed: str(w.embed, DEFAULT_WORKERS_MODELS.embed),
      enhance: str(w.enhance, DEFAULT_WORKERS_MODELS.enhance),
      enhanceMode: w.enhanceMode === 'off' ? 'off' : 'generative'
    }
  };
}

// Cache mémoire par isolat (60 s) : évite une requête Supabase à chaque message pendant les fêtes.
let cached: { at: number; value: ResolvedSettings } | null = null;
const SETTINGS_TTL_MS = 60_000;

export function resetSettingsCache(): void {
  cached = null;
}

export async function loadSettings(store: AiStore, now: () => number = Date.now): Promise<ResolvedSettings> {
  if (cached && now() - cached.at < SETTINGS_TTL_MS) return cached.value;
  let providersRaw: unknown = null;
  let configRaw: unknown = null;
  try {
    [providersRaw, configRaw] = await Promise.all([store.getSetting('ai_providers'), store.getSetting('ai_config')]);
  } catch {
    // Supabase indisponible : on garde la config précédente si on en a une, sinon les valeurs par défaut.
    if (cached) return cached.value;
  }
  const { config, workers } = parseConfig(configRaw);
  const value: ResolvedSettings = { providers: parseProviders(providersRaw), workers, config };
  cached = { at: now(), value };
  return value;
}
