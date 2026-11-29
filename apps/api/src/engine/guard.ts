/**
 * Garde-fou « jamais d'information absente des données du commerçant » (section 6).
 * Deux barrières cumulées avant d'envoyer une réponse issue de l'IA :
 *   1. `validateGrounded` d'IA-3 (adaptateur ci-dessous : on accepte plusieurs formes de retour, par prudence) ;
 *   2. un contrôle local conservateur : prix, pourcentages, numéros, liens et mots engageants (gratuit, garantie, remboursement…)
 *      doivent apparaître dans les données du commerçant.
 * En cas de doute, on rejette : le moteur envoie alors une réponse de repli honnête.
 */
import type { CatalogItem, FaqRow, BusinessRow, OpeningHour, ServiceRow } from "./types";
import { formatOpeningHours, normalize } from "./text";

export interface BusinessData {
  business: BusinessRow;
  catalog: CatalogItem[];
  faqs: FaqRow[];
  openingHours: OpeningHour[];
  services: ServiceRow[];
}

export interface GroundingResult { ok: boolean; reason?: string }
export type ValidateGroundedFn = (answer: string, businessData: BusinessData) => unknown | Promise<unknown>;

/** Normalise le retour de validateGrounded (IA-3) : boolean, ou objet { ok | valid | grounded | isGrounded }. */
export function interpretGuardResult(r: unknown): GroundingResult {
  if (typeof r === "boolean") return { ok: r, reason: r ? undefined : "guard_rejected" };
  if (r && typeof r === "object") {
    const o = r as Record<string, unknown>;
    for (const k of ["ok", "valid", "grounded", "isGrounded"]) if (typeof o[k] === "boolean") return { ok: o[k] as boolean, reason: (o.reason as string | undefined) ?? (o[k] ? undefined : "guard_rejected") };
  }
  return { ok: false, reason: "guard_unreadable_result" }; // forme inconnue : prudence, on rejette
}

function corpusOf(d: BusinessData): string {
  const m = d.business;
  return normalize([
    m.businessName, m.businessType, m.city, m.address, m.phone, m.momoNumber, m.paymentLink, m.paymentInstructions,
    formatOpeningHours(d.openingHours),
    ...d.faqs.flatMap((f) => [f.question, f.answer]),
    ...d.catalog.flatMap((c) => [c.name, c.description, c.aiDescription, c.category, ...c.variants.flatMap((v) => [v.name, ...v.options])])
  ].filter(Boolean).join(" \n "));
}

const digitsOnly = (s: string) => s.replace(/\D/g, "");

/** Mots qui engagent le commerçant : s'ils sont dans la réponse, ils doivent déjà figurer dans ses données. */
const COMMITMENT_STEMS = ["gratuit", "offert", "remise", "reduction", "promo", "garantie", "rembours", "echange", "retour", "solde", "cadeau"];

export function localGroundingCheck(answer: string, d: BusinessData): GroundingResult {
  const corpus = corpusOf(d);
  const corpusDigits = digitsOnly(corpus);
  const ans = normalize(answer);

  // 1. Montants : chaque montant cité doit être un prix connu (catalogue) ou figurer dans les textes du commerçant.
  const prices = new Set<number>(d.catalog.map((c) => Math.round(c.priceXaf)));
  const amountRe = /(\d[\d\s.,]*)\s*(?:f\s*cfa|fcfa|xaf|francs?\s*cfa|francs?|cfa|f\b)/gi;
  for (const m of answer.matchAll(amountRe)) {
    const n = parseInt(m[1].replace(/[\s.,]/g, ""), 10);
    if (!Number.isFinite(n)) continue;
    if (prices.has(n)) continue;
    if (corpusDigits.includes(String(n))) continue;
    return { ok: false, reason: `price_not_in_data:${n}` };
  }

  // 2. Pourcentages (promotions) : seulement s'ils sont écrits dans les données du commerçant.
  for (const m of ans.matchAll(/(\d{1,3})\s*%/g)) if (!corpus.includes(`${m[1]}%`) && !corpus.includes(`${m[1]} %`)) return { ok: false, reason: `percent_not_in_data:${m[1]}` };

  // 3. Numéros de téléphone / Mobile Money.
  for (const m of answer.matchAll(/\+?\d[\d\s.-]{7,}\d/g)) {
    const dg = digitsOnly(m[0]);
    if (dg.length >= 8 && !corpusDigits.includes(dg) && !corpusDigits.includes(dg.replace(/^237/, ""))) return { ok: false, reason: "phone_not_in_data" };
  }

  // 4. Liens.
  for (const m of answer.matchAll(/https?:\/\/[^\s)]+/gi)) if (!corpus.includes(normalize(m[0]).replace(/\s+/g, ""))  && !corpus.includes(m[0].toLowerCase())) return { ok: false, reason: "url_not_in_data" };

  // 5. Mots engageants.
  for (const stem of COMMITMENT_STEMS) if (ans.includes(stem) && !corpus.includes(stem)) return { ok: false, reason: `commitment_not_in_data:${stem}` };

  return { ok: true };
}

export async function checkGrounded(answer: string, data: BusinessData, validate?: ValidateGroundedFn): Promise<GroundingResult> {
  const local = localGroundingCheck(answer, data);
  if (!local.ok) return local;
  if (!validate) return { ok: false, reason: "no_guard_available" }; // pas de garde IA-3 : on n'envoie pas de texte généré
  try {
    return interpretGuardResult(await validate(answer, data));
  } catch {
    return { ok: false, reason: "guard_error" };
  }
}
