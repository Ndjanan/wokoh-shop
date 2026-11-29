import { z } from 'zod';

/**
 * Numéros : on accepte « 6 77 12 34 56 », « 677123456 », « 237677123456 », « +237 677 12 34 56 »
 * et on enregistre toujours au format E.164 (+237…). Autres pays : « + » puis 8 à 15 chiffres.
 */
export function cleanPhone(input: string): string | null {
  const s = input.replace(/[\s.\-()]/g, '');
  if (/^6\d{8}$/.test(s)) return `+237${s}`;
  if (/^237\d{9}$/.test(s)) return `+${s}`;
  if (/^\+\d{8,15}$/.test(s)) return s;
  return null;
}

export const phoneSchema = z.string().trim().transform((v, ctx) => {
  const p = cleanPhone(v);
  if (!p) { ctx.addIssue({ code: 'custom', message: 'Numéro de téléphone invalide' }); return z.NEVER; }
  return p;
});

/** Chaîne vide -> null (les champs de formulaire vides ne doivent pas être enregistrés comme « »). */
const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);
export const optionalText = (max: number) => z.preprocess(emptyToNull, z.string().trim().max(max).nullable());
export const optionalPhone = z.preprocess(emptyToNull, phoneSchema.nullable());
export const optionalHttpsUrl = z.preprocess(
  emptyToNull,
  z.string().trim().max(500).url().refine((u) => u.startsWith('https://'), 'Le lien doit commencer par https://').nullable()
);

/** Heure « HH:MM » (les colonnes time de Postgres renvoient « HH:MM:SS », on tronque en sortie). */
export const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Heure invalide').transform((v) => v.slice(0, 5));
export const hhmm = (v: unknown): string | null => (typeof v === 'string' ? v.slice(0, 5) : null);
