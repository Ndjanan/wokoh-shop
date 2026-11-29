/**
 * Normalisation des numéros en E.164.
 * `makeNormalizer(fn)` essaie d'abord `normalizePhone` d'IA-1 (source de vérité du projet), puis retombe sur
 * une version locale prudente si la fonction lève une erreur ou ne renvoie rien.
 */
export type PhoneNormalizer = (raw: string) => string;

/** Version locale : garde les chiffres, ajoute « + ». Un numéro camerounais local (9 chiffres commençant par 6) reçoit +237. */
export function toE164(raw: string): string {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 9 && digits.startsWith("6")) return `+237${digits}`;
  return `+${digits.replace(/^00/, "")}`;
}

export function makeNormalizer(primary?: (raw: string) => string | null | undefined): PhoneNormalizer {
  return (raw: string) => {
    if (primary) {
      try {
        const v = primary(raw);
        if (v) return v;
      } catch { /* on retombe sur la version locale */ }
    }
    return toE164(raw);
  };
}
