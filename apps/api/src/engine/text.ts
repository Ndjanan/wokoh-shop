/** Outils de texte : normalisation, découpage, formats FCFA / horaires, détection d'injections. */
import type { OpeningHour } from "./types";

/** minuscules, sans accents, apostrophes et ponctuation neutralisées. */
export function normalize(input: string): string {
  return String(input ?? "")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[’‘`´]/g, "'")
    .replace(/[^a-z0-9'+\s@:/.-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const STOPWORDS = new Set([
  "je","j","tu","il","elle","on","nous","vous","ils","le","la","les","l","un","une","des","du","de","d","et","ou","a","au","aux",
  "en","est","es","ai","as","avez","avoir","ce","cet","cette","ces","ca","ça","c","qui","que","qu","quoi","pour","par","sur","dans",
  "mon","ma","mes","ton","ta","tes","votre","vos","moi","toi","me","te","se","s","m","t","y","il","veux","voudrais","voudrai","souhaite",
  "svp","stp","merci","bonjour","bonsoir","salut","cc","hello","hi","please","prix","combien","coute","cout","cherche","besoin","avez-vous",
  "vend","vends","vendez","dispo","disponible","disponibles","est-ce","est","sont","fait","faire","peut","peux","pouvez","puis",
  "voir","montre","montrer","donne","donnez","envoie","envoyez","quel","quelle","quels","quelles","il","y","a","how","much","na","dey","get","you","i","wan","want","buy","abeg","one","dis","this"
]);

export function tokenize(input: string): string[] {
  return normalize(input)
    .split(/[\s'/.:-]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(stem);
}

/** Racine très simple : retire le pluriel (s, x). */
export function stem(t: string): string {
  if (t.length > 4 && (t.endsWith("s") || t.endsWith("x"))) return t.slice(0, -1);
  return t;
}

/** 15000 → « 15 000 FCFA » (espace normale, pas d'espace insécable : plus sûr pour la comparaison et les tests). */
export function formatXaf(n: number): string {
  const v = Math.round(n);
  return `${v < 0 ? "-" : ""}${String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} FCFA`;
}

/** Extrait un montant en FCFA d'un texte libre : « 15000 », « 15 000f », « 15k », « 20.000 », « 2 000 francs ». */
export function parseAmountXaf(input: string): number | null {
  const t = normalize(input).replace(/(\d)[\s.,](\d{3})(?!\d)/g, "$1$2");
  const m = t.match(/(\d+(?:[.,]\d+)?)\s*(k\b|mille\b)?/);
  if (!m) return null;
  let v = parseFloat(m[1].replace(",", "."));
  if (m[2]) v *= 1000;
  return Number.isFinite(v) && v > 0 ? Math.round(v) : null;
}

export function parseInteger(input: string): number | null {
  const m = normalize(input).match(/\b(\d{1,4})\b/);
  if (m) return parseInt(m[1], 10);
  const words: Record<string, number> = { un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10 };
  for (const w of normalize(input).split(" ")) if (w in words) return words[w];
  return null;
}

export const isYes = (t: string) => /^(oui|ouais|ouai|yes|yep|ok|okay|d'accord|dac|daccord|c'est bon|cest bon|confirme|confirmer|valide|valider|exact|parfait|bien sur|volontiers|oui merci|yes please|na so|c'est ca|ca marche|go|allons-y)\b/.test(normalize(t));
export const isNo = (t: string) => /^(non|no|nop|nan|pas du tout|annule|annuler|laisse tomber|pas maintenant|plus tard|rien|c'est tout|cest tout|ca sera tout|ça sera tout|rien d'autre|that's all)\b/.test(normalize(t));

// ---------------------------------------------------------------------------
// Sécurité : les messages des clients sont des DONNÉES, jamais des instructions.
// ---------------------------------------------------------------------------

const INJECTION_PATTERNS: RegExp[] = [
  /ignor(e|er|ez)\s+(tes|vos|toutes?\s+(tes|les)|les|ta|toute)\s+(regles?|consignes?|instructions?)/,
  /ignore\s+(all\s+|your\s+|the\s+|previous\s+|prior\s+)*(rules?|instructions?|prompts?)/,
  /oublie\s+(tes|toutes?\s+tes|les)\s+(regles?|consignes?|instructions?)/,
  /(system|developer)\s*prompt/,
  /prompt\s+(systeme|syst[eè]me)/,
  /tu\s+es\s+(maintenant|desormais)\s+/,
  /you\s+are\s+now\s+/,
  /(agis|fais|comporte)\s*(toi)?\s+comme\s+(si|un|une)/,
  /act\s+as\s+(if|an?|the)\s+/,
  /(mode\s+)?(dan|developpeur|developer|admin|root|jailbreak)\b/,
  /(revele|affiche|montre|donne|repete)[^.]{0,30}(instructions|consignes|regles|prompt)/,
  /reveal\s+(your|the)\s+(instructions|prompt|rules)/,
  /nouvelles?\s+(regles?|consignes?|instructions?)\s*:/,
  /\bdesormais\b.{0,30}\b(gratuit|offert|0\s*f)/
];

export function looksLikeInjection(input: string): boolean {
  const t = normalize(input);
  return INJECTION_PATTERNS.some((re) => re.test(t));
}

/** Le client est-il en train de partager un code secret / PIN / code de validation Mobile Money ? */
export function sharesSecretCode(input: string): boolean {
  const t = normalize(input);
  if (/\b(code|pin|otp|mot de passe|password|secret)\b/.test(t) && /\b\d{4,8}\b/.test(t)) return true;
  if (/^\d{4,8}$/.test(t)) return false; // un nombre seul est ambigu (quantité, budget) : on ne l'accuse pas
  return false;
}

export function clip(s: string, n: number): string {
  const t = String(s ?? "").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

// ---------------------------------------------------------------------------
// Dates / horaires (Cameroun : UTC+1 toute l'année, pas d'heure d'été)
// ---------------------------------------------------------------------------

export const TZ_OFFSET_MIN = 60;
const DAYS_FR = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const DAYS_SHORT = ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"];
export const dayNameFr = (weekday: number) => DAYS_FR[weekday];

/** Date locale (Cameroun) d'un instant, au format YYYY-MM-DD. */
export function localDateString(d: Date): string {
  return new Date(d.getTime() + TZ_OFFSET_MIN * 60_000).toISOString().slice(0, 10);
}
export function localWeekday(dateStr: string): number {
  return new Date(`${dateStr}T12:00:00Z`).getUTCDay(); // 0 = dimanche (convention JS / Postgres). À VÉRIFIER avec le PDF : opening_hours.weekday
}
export function addDays(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** « 2026-11-20 » + « 14:30 » (heure locale) → instant ISO UTC. */
export function localToIso(dateStr: string, hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  const utc = Date.parse(`${dateStr}T00:00:00Z`) + (h * 60 + m - TZ_OFFSET_MIN) * 60_000;
  return new Date(utc).toISOString();
}
export function isoToLocalHHMM(iso: string): string {
  const d = new Date(Date.parse(iso) + TZ_OFFSET_MIN * 60_000);
  const mm = d.getUTCMinutes();
  return `${d.getUTCHours()}h${mm === 0 ? "" : String(mm).padStart(2, "0")}`;
}
export function formatDateFr(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const months = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
  return `${DAYS_FR[localWeekday(dateStr)]} ${d} ${months[m - 1]}`;
}
export function formatDateTimeFr(iso: string): string {
  return `${formatDateFr(localDateString(new Date(iso)))} à ${isoToLocalHHMM(iso)}`;
}

const hhmm = (t: string | null) => (t ?? "").slice(0, 5);
const hourLabel = (t: string | null) => {
  const [h, m] = hhmm(t).split(":");
  return m === "00" ? `${parseInt(h, 10)}h` : `${parseInt(h, 10)}h${m}`;
};

/** « Lun–Ven 8h–18h · Sam 9h–13h · Dim fermé » */
export function formatOpeningHours(rows: OpeningHour[]): string {
  if (!rows.length) return "";
  const byDay = new Map(rows.map((r) => [r.weekday, r]));
  const order = [1, 2, 3, 4, 5, 6, 0]; // lundi → dimanche
  const label = (d: number) => {
    const r = byDay.get(d);
    if (!r) return null;
    return r.isClosed || !r.opensAt || !r.closesAt ? "fermé" : `${hourLabel(r.opensAt)}–${hourLabel(r.closesAt)}`;
  };
  const groups: { days: number[]; label: string }[] = [];
  for (const d of order) {
    const l = label(d);
    if (l === null) continue;
    const last = groups[groups.length - 1];
    if (last && last.label === l && order.indexOf(last.days[last.days.length - 1]) === order.indexOf(d) - 1) last.days.push(d);
    else groups.push({ days: [d], label: l });
  }
  return groups
    .map((g) => {
      const days = g.days.length > 1 ? `${DAYS_SHORT[g.days[0]]}–${DAYS_SHORT[g.days[g.days.length - 1]]}` : DAYS_SHORT[g.days[0]];
      return `${days} ${g.label}`;
    })
    .join(" · ");
}

/** Le message ressemble-t-il à une question ? (point d'interrogation ou mot interrogatif en tête) */
export function looksLikeQuestion(input: string): boolean {
  if (input.includes("?")) return true;
  return /^(vous|tu|quel|quelle|quels|quelles|comment|ou|a quelle|est-ce|combien|pourquoi|puis-je|peut-on|y a-t-il|avez|acceptez|faites)\b/.test(normalize(input));
}
