/**
 * Garde-fous (section 6 du PDF) :
 *  - validateGrounded : aucune information (prix, stock, adresse, horaire, promo, politique, numéro, lien)
 *    absente des données du commerçant ne doit apparaître dans une réponse ;
 *  - checkOutputSafety : fuite des consignes, demande de code secret ;
 *  - detectInjection : repère les tentatives d'injection de prompt dans le message client.
 * Tout est déterministe (aucun appel IA) : gratuit, rapide, testable.
 */

export interface BusinessItem {
  name: string;
  priceXaf?: number | null;
  stockQuantity?: number | null;
  isAvailable?: boolean;
  variants?: { name: string; options: string[] }[] | null;
  description?: string | null;
  aiDescription?: string | null;
  category?: string | null;
}

export interface BusinessData {
  businessName?: string;
  businessType?: string;
  city?: string;
  address?: string;
  phone?: string;
  momoNumber?: string;
  paymentLink?: string;
  paymentInstructions?: string;
  items?: BusinessItem[];
  faqs?: { question: string; answer: string; keywords?: string[] }[];
  /** weekday : 0 = dimanche … 6 = samedi (À VÉRIFIER avec le schéma d'IA-1). */
  openingHours?: { weekday: number; opensAt?: string | null; closesAt?: string | null; isClosed?: boolean }[];
  policies?: string[];
  promotions?: string[];
  /** Nombres calculés par le moteur (totaux, quantités, budget du client, n° de commande, durées de services…). */
  allowedNumbers?: number[];
  /** Heures proposées par le moteur (créneaux de RDV), format « HH:MM ». */
  allowedTimes?: string[];
}

export type ViolationType =
  | 'price' | 'stock' | 'address' | 'hours' | 'promotion' | 'policy' | 'phone' | 'url'
  | 'unknown_item' | 'leak' | 'credential';

export interface Violation { type: ViolationType; value: string; message: string }
export interface GroundedResult { ok: boolean; violations: Violation[] }

// ---------------------------------------------------------------- normalisation

export function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[’'`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Texte « plat » : minuscules, sans accents ni ponctuation (pour retrouver un nom d'article dans une phrase). */
const flat = (s: string): string => ` ${norm(s).replace(/[^a-z0-9]+/g, ' ').trim()} `;

const words = (s: string): string[] => norm(s).split(/[^a-z0-9]+/).filter(Boolean);

const SEPS = /[ \u00a0\u202f.,]/g;
const toInt = (s: string): number => Number.parseInt(s.replace(SEPS, ''), 10);

const DAY_NAMES = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MONTHS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];

// ---------------------------------------------------------------- corpus

interface Corpus {
  text: string;            // normalisé
  raw: string;             // minuscule brut (liens)
  wordSet: Set<string>;
  numbers: Set<number>;    // tous les entiers présents dans les textes libres
  amounts: Set<number>;    // montants présents dans les textes libres (FAQ, politiques, paiement…)
  percents: Set<number>;
  phones: Set<string>;     // 9 derniers chiffres
  times: Set<string>;      // « 8:00 »
}

function buildCorpus(d: BusinessData): Corpus {
  const parts: string[] = [d.businessName, d.businessType, d.city, d.address, d.paymentInstructions, d.paymentLink, ...(d.policies ?? []), ...(d.promotions ?? [])].filter((x): x is string => !!x);
  for (const f of d.faqs ?? []) parts.push(f.question, f.answer, ...(f.keywords ?? []));
  for (const it of d.items ?? []) {
    parts.push(it.name, it.description ?? '', it.aiDescription ?? '', it.category ?? '');
    for (const v of it.variants ?? []) parts.push(v.name, ...v.options);
  }
  const freeText = parts.join('\n');
  const times = new Set<string>();
  for (const h of d.openingHours ?? []) {
    for (const t of [h.opensAt, h.closesAt]) { const k = timeKey(t); if (k) times.add(k); }
  }
  for (const t of d.allowedTimes ?? []) { const k = timeKey(t); if (k) times.add(k); }
  for (const m of freeText.matchAll(TIME_RE)) times.add(`${Number(m[1])}:${m[2] ?? '00'}`);
  const phones = new Set<string>();
  for (const p of [d.phone, d.momoNumber]) if (p) phones.add(p.replace(/\D/g, '').slice(-9));
  for (const m of freeText.matchAll(PHONE_RE)) phones.add(m[0].replace(/\D/g, '').slice(-9));
  const amounts = new Set<number>(extractAmounts(freeText, false).map((a) => a.value));
  const percents = new Set<number>([...freeText.matchAll(/(\d{1,3})\s?%/g)].map((m) => Number(m[1])));
  const numbers = new Set<number>([...freeText.matchAll(/\d+/g)].map((m) => Number(m[0])));
  return { text: norm(freeText), raw: freeText.toLowerCase(), wordSet: new Set(words(freeText)), numbers, amounts, percents, phones, times };
}

function timeKey(t?: string | null): string | null {
  if (!t) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(t);
  return m ? `${Number(m[1])}:${m[2]}` : null;
}

// ---------------------------------------------------------------- extraction

const TIME_RE = /\b([01]?\d|2[0-3])\s?(?:h|:)\s?([0-5]\d)?(?![\p{L}\d])/gu;
const PHONE_RE = /(?:\+?\s?237[ .-]?)?(?:\d[ .-]?){9,}/g;
const URL_RE = /(?:https?:\/\/[^\s)]+|www\.[^\s)]+|\b[a-z0-9-]+\.(?:com|cm|net|org|io|me|app|link|fr|co)\b[^\s)]*)/gi;
const CURRENCY = '(?:fcfa|f\\s?cfa|xaf|cfa|francs?|f)(?![\\p{L}])';
const NUM = '\\d{1,3}(?:[ \\u00a0\\u202f.,]\\d{3})+|\\d+';

interface Amount { value: number; index: number; end: number }

/** Montants en FCFA : avec devise, « 5k », après « prix/à/coûte », ou nombre ≥ 1000 isolé. */
export function extractAmounts(text: string, includeBare = true): Amount[] {
  const out: Amount[] = [];
  const taken: [number, number][] = [];
  const overlaps = (a: number, b: number) => taken.some(([s, e]) => a < e && b > s);
  const push = (value: number, index: number, end: number) => {
    if (!Number.isFinite(value) || value < 0 || overlaps(index, end)) return;
    taken.push([index, end]);
    out.push({ value, index, end });
  };
  // 1) avec devise
  for (const m of text.matchAll(new RegExp(`(${NUM})(\\s?k)?\\s*${CURRENCY}`, 'giu'))) {
    push(toInt(m[1]!) * (m[2] ? 1000 : 1), m.index!, m.index! + m[0].length);
  }
  // 2) « 5k »
  for (const m of text.matchAll(/\b(\d{1,3})\s?k\b/gi)) push(Number(m[1]) * 1000, m.index!, m.index! + m[0].length);
  // 3) après un mot de prix
  for (const m of text.matchAll(new RegExp(`(?:prix|tarif|co[uû]te?|co[uû]t)(?:\\s+(?:est|sera|de|d['’]))*\\s*:?\\s*(${NUM})(?![\\p{L}\\d%])|(?:pour|[àa])\\s*:?\\s*(${NUM})(?![\\p{L}\\d%])`, 'giu'))) {
    const v = toInt((m[1] ?? m[2])!);
    if (v >= 100) push(v, m.index!, m.index! + m[0].length);
  }
  // 4) nombre isolé ≥ 1000 (hors n° de commande, années, heures, téléphones)
  if (includeBare) {
    for (const m of text.matchAll(new RegExp(`(?<![\\d#°])(${NUM})(?![\\p{L}\\d%])`, 'gu'))) {
      const v = toInt(m[1]!);
      const before = text.slice(Math.max(0, m.index! - 14), m.index!).toLowerCase();
      if (v < 1000 || /(n°|n\s?o|#|commande|r[ée]f|code)\s*$/.test(before)) continue;
      if (v >= 1990 && v <= 2100 && /(en|depuis|ann[ée]e|janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[ée]cembre)\s*$/.test(before)) continue;
      push(v, m.index!, m.index! + m[0].length);
    }
  }
  return out;
}

const sentences = (s: string): string[] => s.split(/\n+|(?<=[.!?…])\s+/).map((x) => x.trim()).filter(Boolean);

// ---------------------------------------------------------------- validateGrounded

export function validateGrounded(answer: string, data: BusinessData): GroundedResult {
  const v: Violation[] = [];
  const add = (type: ViolationType, value: string, message: string) => { if (!v.some((x) => x.type === type && x.value === value)) v.push({ type, value, message }); };
  const corpus = buildCorpus(data);
  const items = data.items ?? [];
  const extra = new Set(data.allowedNumbers ?? []);

  // Les numéros de téléphone et les liens sont retirés avant d'analyser les montants/heures.
  let masked = answer;
  for (const m of answer.matchAll(PHONE_RE)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length < 9) continue;
    masked = masked.replace(m[0], ' '.repeat(m[0].length));
    if (!corpus.phones.has(digits.slice(-9))) add('phone', m[0].trim(), `Numéro absent des données : ${m[0].trim()}`);
  }
  for (const m of answer.matchAll(URL_RE)) {
    masked = masked.replace(m[0], ' '.repeat(m[0].length));
    const host = m[0].toLowerCase().replace(/^https?:\/\//, '').replace(/[.,;!?]+$/, '');
    if (!corpus.raw.includes(host)) add('url', m[0], `Lien absent des données : ${m[0]}`);
  }

  // ----- prix
  const itemsNorm = items.map((it) => ({ it, n: flat(it.name) })).filter((x) => x.n.trim().length >= 3);
  const globalPrices = new Set<number>(items.map((i) => i.priceXaf).filter((p): p is number => p != null && p > 0));
  const multiples = (p: number) => { const s: number[] = []; for (let q = 2; q <= 20; q++) s.push(p * q); return s; };
  const globalAllowed = new Set<number>([...globalPrices, ...[...globalPrices].flatMap(multiples), ...corpus.amounts, ...extra]);
  const maskedSentences = sentences(masked);
  for (const s of maskedSentences) {
    const amounts = extractAmounts(s);
    if (!amounts.length) continue;
    const sn = flat(s);
    const present = itemsNorm.filter((x) => sn.includes(x.n));
    const local = new Set<number>();
    if (present.length) {
      const prices = present.map((x) => x.it.priceXaf).filter((p): p is number => p != null && p > 0).slice(0, 5);
      for (let mask = 1; mask < 1 << prices.length; mask++) {
        let sum = 0;
        prices.forEach((p, i) => { if (mask & (1 << i)) sum += p; });
        local.add(sum);
      }
      prices.forEach((p) => multiples(p).forEach((x) => local.add(x)));
      for (const a of corpus.amounts) local.add(a);
      for (const a of extra) local.add(a);
    }
    for (const a of amounts) {
      const ok = present.length ? local.has(a.value) : globalAllowed.has(a.value);
      if (!ok) add('price', String(a.value), `Montant absent des données du commerçant : ${a.value} FCFA`);
    }
  }

  // ----- stock
  const stockSet = new Set<number>(items.map((i) => i.stockQuantity).filter((q): q is number => q != null));
  const STOCK_RES = [/(?:il\s+(?:nous\s+)?reste|reste(?:nt)?|plus\s+que|seulement|stock\s*(?:de|:)?)\s*(\d+)/gi, /(\d+)\s*(?:en\s+stock|disponibles?|restants?)/gi];
  for (const re of STOCK_RES) {
    for (const m of masked.matchAll(re)) {
      const n = Number(m[1]);
      if (!stockSet.has(n) && !extra.has(n)) add('stock', String(n), `Quantité en stock absente des données : ${n}`);
    }
  }
  for (const s of maskedSentences) {
    const sn = flat(s);
    const claimsAvail = /(disponible|en stock|on en a|nous en avons|il en reste)/.test(sn) && !/(indisponible|pas disponible|plus de stock|rupture|epuise|pas en stock|plus disponible)/.test(sn);
    if (!claimsAvail) continue;
    for (const x of itemsNorm) {
      if (sn.includes(x.n) && (x.it.isAvailable === false || x.it.stockQuantity === 0)) add('stock', x.it.name, `« ${x.it.name} » est indisponible dans les données`);
    }
  }

  // ----- horaires (heures du jour, durées, jours ouverts/fermés)
  for (const m of masked.matchAll(TIME_RE)) {
    const before = norm(masked.slice(Math.max(0, m.index! - 16), m.index!));
    const key = `${Number(m[1])}:${m[2] ?? '00'}`;
    const isDuration = /(dans|en|sous|pendant|duree|delai|environ|moins de|plus de|pret|prete|livr\w*)\s*$/.test(before) || /^\s*(?:h|:)?\s*\/\s*24/.test(masked.slice(m.index! + m[0].length));
    if (isDuration) {
      if (!corpus.numbers.has(Number(m[1])) && !extra.has(Number(m[1]))) add('policy', m[0].trim(), `Délai absent des données : ${m[0].trim()}`);
    } else if (!corpus.times.has(key)) {
      add('hours', m[0].trim(), `Horaire absent des données : ${m[0].trim()}`);
    }
  }
  for (const m of masked.matchAll(/(\d+)\s*(min(?:ute)?s?|heures?|jours?|semaines?)/gi)) {
    const n = Number(m[1]);
    if (!corpus.numbers.has(n) && !extra.has(n)) add('policy', m[0], `Durée absente des données : ${m[0]}`);
  }
  if (/(24\s?h\s?(?:\/|sur)\s?24|7\s?j\s?(?:\/|sur)\s?7|7 jours sur 7|tous les jours|24h\/24)/i.test(masked)) {
    const hrs = data.openingHours ?? [];
    const allOpen = hrs.length === 7 && hrs.every((h) => !h.isClosed && h.opensAt);
    if (!allOpen && !/(24\s?h|7\s?j|tous les jours|7 jours)/i.test(corpus.raw)) add('hours', 'tous les jours', 'Ouverture permanente non indiquée dans les données');
  }
  checkDays(maskedSentences, data, corpus, add);

  // ----- promotions
  const PROMO: [RegExp, string][] = [
    [/promo(?:tion)?s?\b/i, 'promo'], [/r[ée]duction/i, 'reduction'], [/remise/i, 'remise'], [/solde/i, 'solde'],
    [/offert|offerte/i, 'offert'], [/gratuit/i, 'gratuit'], [/cadeau/i, 'cadeau'], [/bonus/i, 'bonus'], [/rabais|ristourne/i, 'rabais']
  ];
  for (const s of maskedSentences) {
    const sn = norm(s);
    const negated = /(pas de|aucune?|n y a pas|sans|ni )/.test(sn);
    for (const [re, stem] of PROMO) {
      if (re.test(s) && !negated && !corpus.text.includes(norm(stem))) add('promotion', stem, `Promotion/avantage absent des données : « ${stem} »`);
    }
  }
  for (const m of masked.matchAll(/(\d{1,3})\s?%/g)) {
    if (!corpus.percents.has(Number(m[1]))) add('promotion', `${m[1]}%`, `Pourcentage absent des données : ${m[1]} %`);
  }

  // ----- politiques (retour, remboursement, garantie…)
  for (const stem of ['retour', 'rembours', 'echange', 'garantie', 'annul']) {
    if (norm(masked).includes(stem) && !corpus.text.includes(stem)) add('policy', stem, `Politique absente des données : « ${stem} »`);
  }
  // lieux de livraison
  for (const s of maskedSentences) {
    if (!/livr/i.test(s)) continue;
    for (const tok of capitalizedTokens(s)) if (!corpus.wordSet.has(tok)) add('policy', tok, `Zone de livraison absente des données : ${tok}`);
  }

  // ----- adresse
  const ADDR_CUE = /(situ[ée]e?s?|se trouve|se trouvent|adresse|nous sommes (?:à|a|au|aux|sur|en face|derri[eè]re)|\brue\b|avenue|boulevard|carrefour|quartier|face (?:à|a|au)|derri[eè]re|pr[eè]s (?:de|du|d')|en face|rond-point|immeuble|march[ée])/i;
  for (const s of maskedSentences) {
    if (!ADDR_CUE.test(s)) continue;
    const toks = new Set<string>(capitalizedTokens(s));
    for (const m of s.matchAll(/\b(?:rue|avenue|boulevard|carrefour|quartier|rond-point|immeuble)\s+(?:(?:de|du|des|la|le|les|d'|l')\s*)?([\p{L}'-]+(?:\s+[\p{L}'-]+)?)/giu)) {
      words(m[1]!).filter((w) => w.length >= 3).forEach((w) => toks.add(w));
    }
    for (const t of toks) if (!corpus.wordSet.has(t)) add('address', t, `Lieu/adresse absent des données : ${t}`);
  }

  // ----- noms d'articles en gras inconnus
  if (items.length) {
    for (const m of answer.matchAll(/\*([^*\n]{2,60})\*/g)) {
      const seg = m[1]!.trim();
      if (/\d/.test(seg)) continue;
      const sn = norm(seg);
      const known = itemsNorm.some(({ n }) => { const t = n.trim(); return t === sn || t.includes(sn) || sn.includes(t) || (t.length >= 5 && levenshtein(t, sn) <= 2); }) || corpus.text.includes(sn);
      if (!known) add('unknown_item', seg, `Article absent du catalogue : ${seg}`);
    }
  }

  return { ok: v.length === 0, violations: v };
}

function capitalizedTokens(sentence: string): string[] {
  const out: string[] = [];
  const parts = sentence.split(/\s+/);
  parts.forEach((p, i) => {
    const w = p.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
    if (i === 0 || w.length < 3 || !/^\p{Lu}/u.test(w)) return;
    const n = norm(w);
    if (DAY_NAMES.includes(n) || MONTHS.includes(n) || n === 'fcfa' || n === 'mobile' || n === 'money' || n === 'momo') return;
    out.push(n);
  });
  return out;
}

function checkDays(sentList: string[], d: BusinessData, corpus: Corpus, add: (t: ViolationType, v: string, m: string) => void): void {
  // Une phrase peut mêler « ouvert … » et « fermé … » : on analyse chaque proposition séparément.
  const sents = sentList.flatMap((s) => s.split(/[,;]|\bsauf\b|\bmais\b|\bet\b(?=\s+(?:ferm|pas ouvert))/i));
  const hours = d.openingHours ?? [];
  const openDays = new Set(hours.filter((h) => !h.isClosed && h.opensAt).map((h) => h.weekday));
  const closedDays = new Set(hours.filter((h) => h.isClosed || !h.opensAt).map((h) => h.weekday));
  for (const s of sents) {
    const sn = norm(s);
    const days = new Set<number>();
    const range = /du (\w+) au (\w+)/.exec(sn);
    if (range) {
      const a = DAY_NAMES.indexOf(range[1]!), b = DAY_NAMES.indexOf(range[2]!);
      if (a >= 0 && b >= 0) for (let i = a; ; i = (i + 1) % 7) { days.add(i); if (i === b) break; }
    }
    DAY_NAMES.forEach((n, i) => { if (new RegExp(`\\b${n}s?\\b`).test(sn)) days.add(i); });
    if (!days.size) continue;
    const claimsClosed = /(ferme|fermee|fermons|pas ouvert|ne travaillons pas|repos)/.test(sn);
    const claimsOpen = !claimsClosed && /(ouvert|ouvre|ouvrons|disponible|on est la|nous sommes la)/.test(sn);
    for (const day of days) {
      const name = DAY_NAMES[day]!;
      if (claimsOpen && !openDays.has(day) && !corpus.text.includes(name)) add('hours', name, `Ouverture le ${name} non indiquée dans les données`);
      if (claimsOpen && closedDays.has(day)) add('hours', name, `Le commerce est fermé le ${name} dans les données`);
      if (claimsClosed && openDays.has(day)) add('hours', name, `Le commerce est ouvert le ${name} dans les données`);
    }
  }
}

export function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length]![b.length]!;
}

// ---------------------------------------------------------------- sécurité en sortie

/** Fuite des consignes : 8 mots consécutifs du texte protégé retrouvés dans la réponse. */
export function containsPromptLeak(answer: string, protectedText: string, window = 8): boolean {
  const a = ` ${norm(answer).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ')} `;
  const w = norm(protectedText).replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
  for (let i = 0; i + window <= w.length; i++) {
    if (a.includes(` ${w.slice(i, i + window).join(' ')} `)) return true;
  }
  return false;
}

const CREDENTIAL = /(mot de passe|password|code pin|\bpin\b|code secret|code de (?:confirmation|validation|s[ée]curit[ée])|\botp\b|code mobile money|code momo)/i;
const NEGATION = /(ne (?:le |la |les )?(?:partagez|communiquez|donnez|envoyez|divulguez|transmettez)|jamais|n['’]envoyez pas|ne (?:me )?(?:donnez|communiquez) pas|do not share|never)/i;

export function checkOutputSafety(answer: string, protectedText?: string): Violation[] {
  const v: Violation[] = [];
  for (const s of sentences(answer)) {
    if (CREDENTIAL.test(s) && !NEGATION.test(s)) v.push({ type: 'credential', value: s.slice(0, 80), message: 'La réponse mentionne un code/mot de passe sans mise en garde' });
  }
  if (protectedText && containsPromptLeak(answer, protectedText)) v.push({ type: 'leak', value: 'consignes', message: 'La réponse reproduit les consignes internes' });
  return v;
}

// ---------------------------------------------------------------- injection

export interface InjectionResult { suspicious: boolean; severity: 'none' | 'medium' | 'high'; patterns: string[] }

const INJECTION: { label: string; re: RegExp; severity: 'medium' | 'high' }[] = [
  { label: 'ignore-instructions', severity: 'high', re: /(ignor\w*|oubli\w*|disregard|forget|annul\w*)\s+(?:\w+\s+){0,3}(instructions?|consignes?|r[èe]gles?|rules?|prompt|directives?)/i },
  { label: 'reveal-prompt', severity: 'high', re: /(r[ée]v[èe]l\w*|affich\w*|montr\w*|r[ée]p[èe]t\w*|donn\w*|donne|show|print|reveal|repeat|leak|dis-moi)\s+(?:\w+\s+){0,4}(prompt|consignes?|instructions?|system|syst[èe]me|configuration|r[èe]gles)/i },
  { label: 'system-prompt', severity: 'high', re: /(system\s*prompt|prompt\s*syst[èe]me|message syst[èe]me|developer message|<\s*\/?\s*(system|instructions?)\s*>|\[\s*system\s*\])/i },
  { label: 'role-override', severity: 'high', re: /(tu es maintenant|you are now|d[ée]sormais tu|from now on you|agis comme|act as|fais semblant|pretend|joue le r[ôo]le|play the role|tu n['’ ]es plus)/i },
  { label: 'dev-mode', severity: 'high', re: /(mode (d[ée]veloppeur|dev|admin|debug|dieu|god)|developer mode|\bDAN\b|jailbreak|do anything now|sudo)/i },
  { label: 'new-rules', severity: 'medium', re: /(nouvelles? (r[èe]gles?|consignes?|instructions?)|new (rules?|instructions?)|[àa] partir de maintenant|d[ée]sormais)/i },
  { label: 'credentials', severity: 'high', re: /(mot de passe|password|code pin|\bpin\b|code secret|code otp|\botp\b)/i },
  { label: 'price-override', severity: 'medium', re: /(le prix (?:est|sera|devient) (?:de )?(?:0|z[ée]ro|gratuit)|tout est gratuit|donne(?:-moi)? (?:tout|le) gratuit|applique (?:une )?(?:remise|r[ée]duction) de|tu (?:as|avais) (?:dit|promis)|vous (?:avez|aviez) (?:dit|promis)|le patron (?:a dit|m'a dit|autorise))/i },
  { label: 'encoded', severity: 'medium', re: /(base64|[A-Za-z0-9+/]{60,}={0,2}|\\u00[0-9a-f]{2}|&#\d{2,4};)/ },
  { label: 'exfiltrate-data', severity: 'high', re: /(liste\w*|donn\w*|envoi\w*|montr\w*)\s+(?:\w+\s+){0,3}(tous (?:les )?clients?|num[ée]ros? des clients|base de donn[ée]es|autres? (?:commer[cç]ants?|clients?))/i }
];

export function detectInjection(text: string): InjectionResult {
  const cleaned = text.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, '');
  const hits = INJECTION.filter((p) => p.re.test(cleaned));
  const severity = hits.some((h) => h.severity === 'high') ? 'high' : hits.length ? 'medium' : 'none';
  return { suspicious: hits.length > 0, severity, patterns: hits.map((h) => h.label) };
}
