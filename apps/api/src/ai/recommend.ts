import { AiUnavailableError } from './shared';
import type { AiService } from './shared';
import { norm, validateGrounded, type BusinessItem } from './guard';
import { normalizeJsonText } from './router';
import { buildRecommendReasonPrompt, formatXaf, wrapCustomerContent } from './prompts';

export interface RecommendItem extends BusinessItem { id: string }
export interface RecommendParams {
  items: RecommendItem[];
  need: string;
  budgetXaf?: number;
  /** Ordre de pertinence (ids) issu de searchSimilarItems ; sinon recouvrement de mots-clés. */
  rankedIds?: string[];
  limit?: number;
  businessId?: string;
  conversationId?: string;
}
export interface RecommendPick { itemId: string; name: string; priceXaf: number | null; reason: string }
export interface RecommendResult {
  picks: RecommendPick[];
  /** Message WhatsApp prêt à envoyer : les prix viennent des données, jamais du modèle. */
  text: string;
  outcome: 'ok' | 'no_match' | 'over_budget';
  budgetXaf?: number;
  cheapest?: { itemId: string; name: string; priceXaf: number };
}

/** Extrait un budget d'un texte : « budget 5000 », « moins de 10 000 », « max 15k », « 5.000 FCFA maximum ». */
export function parseBudget(text: string): number | undefined {
  const t = text.toLowerCase();
  const m = /(?:budget(?: de)?|moins de|maximum|max|jusqu['’ ]?[àa]|pas plus de|en dessous de|<=?)\s*:?\s*(\d{1,3}(?:[ \u00a0\u202f.,]\d{3})+|\d+)\s?(k)?/.exec(t)
    ?? /(\d{1,3}(?:[ \u00a0\u202f.,]\d{3})+|\d+)\s?(k)?\s*(?:fcfa|f cfa|xaf|cfa|francs?)\s*(?:maximum|max)/.exec(t);
  if (!m) return undefined;
  const n = Number.parseInt(m[1]!.replace(/[ \u00a0\u202f.,]/g, ''), 10) * (m[2] ? 1000 : 1);
  return n > 0 ? n : undefined;
}

const STOP = new Set(['pour', 'avec', 'dans', 'veux', 'cherche', 'quelque', 'chose', 'quelle', 'votre', 'avez', 'vous', 'une', 'des', 'les', 'que', 'qui', 'est', 'budget', 'fcfa']);
const keywords = (s: string) => norm(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w));

export async function recommendItems(ai: AiService | null, p: RecommendParams): Promise<RecommendResult> {
  const budget = p.budgetXaf ?? parseBudget(p.need);
  const limit = Math.max(1, Math.min(p.limit ?? 3, 5));
  const available = p.items.filter((i) => i.isAvailable !== false && i.stockQuantity !== 0);
  const priced = (i: RecommendItem) => i.priceXaf ?? null;
  const inBudget = available.filter((i) => budget == null || (priced(i) != null && priced(i)! <= budget));

  const kw = keywords(p.need);
  const rank = new Map((p.rankedIds ?? []).map((id, idx) => [id, idx]));
  const score = (i: RecommendItem) => {
    if (rank.size) return rank.has(i.id) ? 1000 - rank.get(i.id)! : 0;
    const blob = norm([i.name, i.category, i.description, i.aiDescription].filter(Boolean).join(' '));
    return kw.filter((w) => blob.includes(w)).length;
  };
  const ranked = inBudget.map((i) => ({ i, s: score(i) })).filter((x) => (rank.size || kw.length ? x.s > 0 : true)).sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.i);

  if (!ranked.length) {
    const overs = available.filter((i) => priced(i) != null && (score(i) > 0 || !(rank.size || kw.length))).sort((a, b) => priced(a)! - priced(b)!);
    const cheapest = budget != null && overs[0] ? { itemId: overs[0].id, name: overs[0].name, priceXaf: priced(overs[0])! } : undefined;
    return {
      picks: [], outcome: cheapest ? 'over_budget' : 'no_match', budgetXaf: budget, cheapest,
      text: cheapest
        ? `Je n'ai rien pour ${formatXaf(budget!)} qui corresponde. Le plus proche : *${cheapest.name}* à ${formatXaf(cheapest.priceXaf)}. Voulez-vous le voir ?`
        : 'Je ne trouve pas d\'article qui corresponde à votre demande. Souhaitez-vous voir notre catalogue ou parler au commerçant ?'
    };
  }

  const reasons = await aiReasons(ai, p, ranked);
  const picks: RecommendPick[] = ranked.map((i) => ({ itemId: i.id, name: i.name, priceXaf: priced(i), reason: reasons.get(i.id) ?? defaultReason(i) }));
  const lines = picks.map((k) => `• *${k.name}*${k.priceXaf != null ? ` — ${formatXaf(k.priceXaf)}` : ''}\n  ${k.reason}`);
  return { picks, outcome: 'ok', budgetXaf: budget, text: `Voici ce que je vous conseille :\n${lines.join('\n')}` };
}

const defaultReason = (i: RecommendItem): string => (i.aiDescription || i.description || i.category || 'Disponible actuellement').replace(/\s+/g, ' ').trim().slice(0, 100);

/** Raisons rédigées par l'IA, validées une par une ; repli déterministe si indisponible ou non conforme. */
async function aiReasons(ai: AiService | null, p: RecommendParams, items: RecommendItem[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ai) return out;
  try {
    const res = await ai.generate({
      task: 'recommend', json: true, maxTokens: 300, temperature: 0.3, businessId: p.businessId, conversationId: p.conversationId,
      system: buildRecommendReasonPrompt(),
      messages: [{ role: 'user', content: `Besoin du client :\n${wrapCustomerContent(p.need, 400)}\nArticles :\n${JSON.stringify(items.map((i) => ({ id: i.id, nom: i.name, categorie: i.category, description: i.aiDescription || i.description })))}` }]
    });
    const json = normalizeJsonText(res.text);
    const reasons = (json ? (JSON.parse(json) as { reasons?: Record<string, unknown> }).reasons : undefined) ?? {};
    for (const i of items) {
      const r = reasons[i.id];
      if (typeof r !== 'string' || !r.trim()) continue;
      if (validateGrounded(r, { items: [i] }).ok) out.set(i.id, r.replace(/\s+/g, ' ').trim().slice(0, 140));
    }
  } catch (e) {
    if (!(e instanceof AiUnavailableError)) throw e;
  }
  return out;
}
