import { AiRouter, flushLog } from './router';
import { sharedBreaker, type CircuitBreaker } from './breaker';
import { WorkersAiMedia } from './media';
import { buildProviders } from './registry';
import { loadSettings } from './settings';
import { createSupabaseStore, type AiStore } from './store';
import type { GenerateRequest, ImageDescription } from './shared';
import type { AiEnv, AiServiceEx, GenerateResultEx, Provider } from './types';

export { AiUnavailableError } from './shared';
export type { AiService, AiTask, GenerateRequest, GenerateResult, ImageDescription } from './shared';
export type { AiEnv, AiServiceEx, GenerateResultEx, Provider, ProviderConfig } from './types';
export { registerProviderKind } from './registry';
export { MockProvider } from './providers/mock';
export { ProviderError } from './errors';
export { validateGrounded, detectInjection, checkOutputSafety } from './guard';
export type { BusinessData, Violation, GroundedResult } from './guard';
export { indexCatalogItem, searchSimilarItems, searchSimilarItemsDetailed } from './search';
export { detectIntent, detectIntentByRules } from './intent';
export { recommendItems } from './recommend';
export { answerCustomer } from './answer';

export interface CreateAiServiceOptions {
  /** ctx.waitUntil : écritures (logs, statut, cache) hors du chemin de réponse. Recommandé dans le consommateur de queue. */
  waitUntil?: (p: Promise<unknown>) => void;
  // --- injections pour les tests ---
  store?: AiStore;
  providers?: Provider[];
  breaker?: CircuitBreaker;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  fetchImpl?: typeof fetch;
}

/** Point d'entrée : `const ai = createAiService(env)`. Voir HANDOFF_3.md pour les exports exacts. */
export function createAiService(env: AiEnv, opts: CreateAiServiceOptions = {}): AiServiceEx {
  const store = opts.store ?? createSupabaseStore(env);
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const settings = () => loadSettings(store, now);
  const providers = async (): Promise<Provider[]> => {
    if (opts.providers) return opts.providers;
    const s = await settings();
    return buildProviders(s.providers, env, { fetchImpl: opts.fetchImpl }).providers;
  };
  const router = new AiRouter({
    store, settings, providers, kv: env.CACHE, breaker: opts.breaker ?? sharedBreaker,
    now, sleep, random: opts.random ?? Math.random, waitUntil: opts.waitUntil
  });
  const media = new WorkersAiMedia({ ai: env.AI, store, settings, kv: env.CACHE, sleep, now, waitUntil: opts.waitUntil });

  return {
    generate: (req: GenerateRequest): Promise<GenerateResultEx> => router.generate(req),
    transcribe: (audio, mime) => media.transcribe(audio, mime),
    describeImage: (image, mime): Promise<ImageDescription> => media.describeImage(image, mime),
    embed: (texts) => media.embed(texts),
    enhanceImage: (image, mime) => media.enhanceImage(image, mime),
    async updateLog(logId, patch) {
      await flushLog(logId);
      const clean = { ...patch, question: patch.question?.slice(0, 300) };
      try { await store.updateLog(logId, clean); } catch (e) { console.warn('[ai] updateLog a échoué', (e as Error).message); }
    }
  };
}
