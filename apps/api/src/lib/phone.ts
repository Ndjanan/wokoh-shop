/**
 * Normalisation des numéros de téléphone au format E.164 (`+237670000011`).
 *
 * Pourquoi : WhatsApp, Mobile Money et le formulaire du commerçant écrivent un même
 * numéro de 10 façons. La clé `contacts(business_id, whatsapp_id)` exige UN seul format.
 *
 * Règles (pays par défaut : Cameroun, +237) :
 *  - « 6 70 00 00 11 », « 670000011 », « 0670000011 »  -> +237670000011 (format local)
 *  - « 237670000011 » (ids WhatsApp sans « + »)        -> +237670000011
 *  - « 00237 670 000 011 », « +237 670-000-011 »       -> +237670000011
 *  - autre pays : « +33 6 12 34 56 78 » ou « 33612345678 » -> +33612345678
 *  - tout le reste (lettres, trop court/long)           -> null
 */

const CAMEROON_CC = '237';
/** E.164 : « + », 1er chiffre 1-9, 8 à 15 chiffres au total (hors « + »). */
const E164_RE = /^\+[1-9][0-9]{7,14}$/;
/** Numéro camerounais national : 9 chiffres, jamais 0 ou 1 en tête. */
const CM_NATIONAL_RE = /^[2-9][0-9]{8}$/;

export interface NormalizePhoneOptions {
  /** Indicatif utilisé pour les numéros sans préfixe international. Défaut : '237'. */
  defaultCountryCode?: string;
}

/** Retourne le numéro en E.164, ou `null` s'il est invalide. Ne lève jamais d'exception. */
export function normalizePhone(input: unknown, options: NormalizePhoneOptions = {}): string | null {
  if (typeof input !== 'string' && typeof input !== 'number') return null;
  const cc = (options.defaultCountryCode ?? CAMEROON_CC).replace(/\D/g, '');
  let raw = String(input).trim();
  if (raw === '' || raw.length > 40) return null;

  // Uniquement des séparateurs courants autorisés : espaces, tirets, points, parenthèses.
  if (/[^\d+\s().-]/.test(raw)) return null;

  // Un seul « + » est permis, et seulement en tête (éventuellement après « ( » ou des espaces :
  // « (+237) 670... »). Ailleurs c'est une faute de frappe.
  const plusCount = (raw.match(/\+/g) ?? []).length;
  if (plusCount > 1 || (plusCount === 1 && !/^[\s(]*\+/.test(raw))) return null;
  const hasPlus = plusCount === 1;
  let digits = raw.replace(/\D/g, '');
  if (digits === '') return null;

  // « 00 » = préfixe d'appel international (équivalent de « + »).
  let international = hasPlus;
  if (!international && digits.startsWith('00')) {
    digits = digits.slice(2);
    international = true;
  }

  if (international) {
    return finalize(digits);
  }

  // --- Sans préfixe international ---
  // Id WhatsApp / numéro complet sans « + » : « 237670000011 ».
  if (digits.startsWith(cc) && digits.length === cc.length + 9 && cc === CAMEROON_CC) {
    return finalize(digits);
  }
  if (cc === CAMEROON_CC) {
    // Format local à 9 chiffres, ou avec un 0 de tête (« 0670000011 »), toléré.
    const national = digits.length === 10 && digits.startsWith('0') ? digits.slice(1) : digits;
    if (CM_NATIONAL_RE.test(national)) return finalize(cc + national);
  } else if (digits.length >= 8 && digits.length <= 10 && !digits.startsWith('0')) {
    return finalize(cc + digits);
  } else if (digits.length >= 8 && digits.length <= 11 && digits.startsWith('0')) {
    return finalize(cc + digits.slice(1));
  }

  // Numéro étranger écrit sans « + » (11 à 15 chiffres, ex. « 33612345678 »).
  if (digits.length >= 11 && digits.length <= 15 && !digits.startsWith('0')) {
    return finalize(digits);
  }
  return null;
}

/** Valide la forme E.164 + la règle des 9 chiffres pour +237. */
function finalize(digits: string): string | null {
  const e164 = `+${digits}`;
  if (!E164_RE.test(e164)) return null;
  if (digits.startsWith(CAMEROON_CC)) {
    const national = digits.slice(CAMEROON_CC.length);
    if (!CM_NATIONAL_RE.test(national)) return null;
  }
  return e164;
}

/** Vrai si la chaîne est DÉJÀ un numéro E.164 valide (sans normalisation). */
export function isE164(value: unknown): value is string {
  return typeof value === 'string' && E164_RE.test(value) && normalizePhone(value) === value;
}

/** Vrai pour un mobile camerounais (+2376XXXXXXXX) : utile pour valider un numéro Mobile Money. */
export function isCameroonMobile(value: unknown): boolean {
  const n = normalizePhone(value);
  return n !== null && /^\+2376[0-9]{8}$/.test(n);
}

/** « +237670000011 » -> « 237670000011 » (forme sans « + » utilisée par certains fournisseurs). */
export function toDigits(e164: string): string {
  return e164.replace(/^\+/, '');
}
