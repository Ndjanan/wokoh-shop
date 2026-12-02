/** Recherche locale (sans IA) dans la FAQ et le catalogue du commerçant. */
import type { CatalogItem, FaqRow } from "./types";
import { normalize, tokenize } from "./text";

export interface FaqMatch { faq: FaqRow; score: number }

/** Score 0..1 : mots-clés du commerçant (fort), puis recouvrement des mots de la question. */
export function matchFaqs(text: string, faqs: FaqRow[]): FaqMatch[] {
  const n = normalize(text);
  const tokens = new Set(tokenize(text));
  const out: FaqMatch[] = [];
  for (const faq of faqs) {
    if (!faq.isActive) continue;
    if (normalize(faq.question) === n) { out.push({ faq, score: 1 }); continue; }
    const kw = (faq.keywords ?? []).map(normalize).filter(Boolean);
    const kwHit = kw.some((k) => new RegExp(`(^|\\s)${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(s|x)?(\\s|$)`).test(n));
    const qTokens = new Set(tokenize(faq.question));
    let inter = 0;
    for (const t of tokens) if (qTokens.has(t)) inter++;
    const overlap = qTokens.size ? inter / qTokens.size : 0;
    const coverage = tokens.size ? inter / tokens.size : 0;
    const f1 = overlap + coverage > 0 ? (2 * overlap * coverage) / (overlap + coverage) : 0;
    const score = kwHit ? Math.max(0.85, f1) : f1;
    if (score > 0) out.push({ faq, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

export const FAQ_ACCEPT = 0.6;
export const FAQ_AMBIGUOUS = 0.35;

export interface ItemMatch { item: CatalogItem; score: number }

const itemTokens = (it: CatalogItem) => ({
  name: new Set(tokenize(it.name)),
  cat: new Set(tokenize(it.category ?? "")),
  rest: new Set(tokenize([it.description ?? "", it.aiDescription ?? "", ...it.variants.flatMap((v) => [v.name, ...v.options])].join(" ")))
});

/** Recherche par mots : nom (3) > catégorie (2) > description / variantes (1). */
export function searchItems(text: string, items: CatalogItem[], limit = 5): ItemMatch[] {
  const q = tokenize(text);
  if (!q.length) return [];
  const out: ItemMatch[] = [];
  for (const item of items) {
    const t = itemTokens(item);
    let w = 0, strong = false;
    for (const tok of q) {
      if (t.name.has(tok)) { w += 3; strong = true; }
      else if (t.cat.has(tok)) { w += 2; strong = true; }
      else if (t.rest.has(tok)) w += 1;
    }
    if (strong || w >= 2) out.push({ item, score: w / (3 * q.length) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Retrouve UN article désigné par son nom (ex. « la robe wax rouge ») : seulement si un article domine nettement. */
export function findItemByName(text: string, items: CatalogItem[]): CatalogItem | null {
  const byLink = findItemByLink(text, items);
  if (byLink) return byLink;
  const res = searchItems(text, items, 3);
  if (!res.length) return null;
  if (res.length === 1 || res[0].score - res[1].score >= 0.15) return res[0].item;
  return null;
}

export const isInStock = (it: CatalogItem) => it.isAvailable && (it.stockQuantity === null || it.stockQuantity > 0);

export function uniqueCategories(items: CatalogItem[]): string[] {
  return [...new Set(items.map((i) => (i.category ?? "").trim()).filter(Boolean))];
}

const slugifyName = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/**
 * Le client colle le lien d'une fiche produit du site (…/produits/<nom>-<6 premiers caractères de l'id>).
 * On retrouve l'article exact grâce à ce suffixe, sans deviner par les mots.
 */
export function findItemByLink(text: string, items: CatalogItem[]): CatalogItem | null {
  const urls = text.match(/https?:\/\/[^\s]+/gi);
  if (!urls) return null;
  for (const u of urls) {
    const m = u.match(/\/produits\/([^/?#\s]+)/i);
    if (!m) continue;
    let slug = m[1].toLowerCase();
    try { slug = decodeURIComponent(slug); } catch { /* garde tel quel */ }
    const suffix = slug.match(/-([0-9a-f]{6})$/)?.[1];
    if (suffix) {
      const hit = items.find((it) => it.id.toLowerCase().startsWith(suffix) && slugifyName(it.name) === slug.slice(0, -7));
      if (hit) return hit;
      const loose = items.filter((it) => it.id.toLowerCase().startsWith(suffix));
      if (loose.length === 1) return loose[0];
    }
    const byName = items.find((it) => slugifyName(it.name) === slug);
    if (byName) return byName;
  }
  return null;
}
