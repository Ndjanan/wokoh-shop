/**
 * Câblage de production : assemble les vraies dépendances (IA-1, IA-3, IA-5) en un seul endroit.
 * Si une signature d'une autre zone diffère de ce que le contrat annonce, c'est ICI qu'on adapte (pas dans le moteur).
 */
import type { Bindings } from "../env";
import { getSupabaseAdmin } from "../auth";
import { normalizePhone } from "../lib";
import { createAiService } from "../ai";
import { searchSimilarItems } from "../ai/search";
import { validateGrounded } from "../ai/guard";
import { getBotAccess } from "../bot/access";
import { createMessenger } from "../whatsapp";
import { makeNormalizer } from "../whatsapp/phone";
import type { EngineDeps, SimilarHit } from "./deps";
import { createKvRateLimiter } from "./ratelimit";
import { createSupabaseEngineStore } from "./store.supabase";

export function defaultDeps(env: Bindings): EngineDeps {
  const db = getSupabaseAdmin(env);
  const normalize = makeNormalizer(normalizePhone as (raw: string) => string);
  return {
    store: createSupabaseEngineStore(db),
    messenger: createMessenger(env),
    ai: createAiService(env),
    getBotAccess: (botId) => getBotAccess(env, botId),
    // IA-3 : retour attendu = liste de { item_id | itemId | id, score | similarity }. À VÉRIFIER avec IA-3.
    searchSimilar: async ({ businessId, embedding, text, limit }) => {
      const rows = (await searchSimilarItems(env, { businessId, embedding, text, limit })) as unknown as any[];
      return (rows ?? []).map((r): SimilarHit => ({ itemId: String(r.item_id ?? r.itemId ?? r.id), score: Number(r.score ?? r.similarity ?? 0) }));
    },
    validateGrounded: (answer, data) => validateGrounded(answer, data as never),
    rateLimiter: createKvRateLimiter(env.CACHE),
    normalizePhone: normalize,
    now: () => new Date(),
    log: (level, msg, extra) => console[level](JSON.stringify({ scope: "engine", msg, ...extra }))
  };
}
