import { OpenAiCompatibleProvider } from './providers/openai-compatible';
import { WorkersAiTextProvider } from './providers/workers-ai';
import type { AiEnv, Provider, ProviderConfig } from './types';

export interface FactoryDeps { fetchImpl?: typeof fetch }
/** Une fabrique renvoie le fournisseur, ou null (+ raison) s'il n'est pas configuré. */
export type ProviderFactory = (cfg: ProviderConfig, env: AiEnv, deps: FactoryDeps) => Provider | { skip: string };

const factories = new Map<string, ProviderFactory>();

/**
 * Ajouter un NOUVEAU type de fournisseur = appeler registerProviderKind(...) une fois, puis l'ajouter
 * dans app_settings.ai_providers. Le routeur, le cache, le circuit breaker et les logs n'ont pas à changer.
 */
export function registerProviderKind(kind: string, factory: ProviderFactory): void {
  factories.set(kind, factory);
}

export function unregisterProviderKind(kind: string): void {
  factories.delete(kind);
}

const readEnv = (env: AiEnv, name: string): string | undefined => {
  const v = (env as unknown as Record<string, unknown>)[name];
  return typeof v === 'string' && v ? v : undefined;
};

registerProviderKind('openai_compatible', (cfg, env, deps) => {
  const baseUrl = readEnv(env, cfg.baseUrlEnv ?? 'FREELLM_BASE_URL');
  const apiKey = readEnv(env, cfg.apiKeyEnv ?? 'FREELLM_API_KEY');
  if (!baseUrl || !apiKey) return { skip: 'URL de base ou clé API absente des variables d\'environnement' };
  return new OpenAiCompatibleProvider({ config: cfg, baseUrl, apiKey, fetchImpl: deps.fetchImpl });
});

registerProviderKind('workers_ai', (cfg, env) => {
  if (!env.AI) return { skip: 'binding AI absent' };
  return new WorkersAiTextProvider(env.AI, cfg);
});

export function buildProviders(
  configs: ProviderConfig[],
  env: AiEnv,
  deps: FactoryDeps = {}
): { providers: Provider[]; skipped: { name: string; reason: string }[] } {
  const providers: Provider[] = [];
  const skipped: { name: string; reason: string }[] = [];
  for (const cfg of configs) {
    if (!cfg.enabled) { skipped.push({ name: cfg.name, reason: 'désactivé' }); continue; }
    const factory = factories.get(cfg.kind);
    if (!factory) { skipped.push({ name: cfg.name, reason: `type inconnu « ${cfg.kind} »` }); continue; }
    try {
      const res = factory(cfg, env, deps);
      if ('skip' in res) skipped.push({ name: cfg.name, reason: res.skip });
      else providers.push(res);
    } catch (err) {
      skipped.push({ name: cfg.name, reason: (err as Error).message });
    }
  }
  return { providers, skipped };
}
