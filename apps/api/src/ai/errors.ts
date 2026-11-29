export type ProviderErrorKind =
  | 'timeout'        // délai dépassé
  | 'network'        // réseau coupé / DNS
  | 'server'         // 5xx
  | 'rate_limited'   // 429 (limite par minute) : on bascule tout de suite
  | 'quota'          // quota épuisé (jour/mois, 402…) : on bascule et on met en pause longtemps
  | 'auth'           // 401/403 : clé invalide, mise en pause longue
  | 'bad_request'    // 400/404/422 : requête refusée (ne compte pas comme panne)
  | 'invalid_output' // réponse vide ou JSON invalide
  | 'unconfigured';  // fournisseur sans URL/clé

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly status?: number;
  readonly retryAfterSec?: number;

  constructor(kind: ProviderErrorKind, message: string, opts: { status?: number; retryAfterSec?: number } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.status = opts.status;
    this.retryAfterSec = opts.retryAfterSec;
  }

  /** Erreurs transitoires : ça vaut la peine de réessayer sur le même fournisseur. */
  get retryable(): boolean {
    return this.kind === 'timeout' || this.kind === 'network' || this.kind === 'server' || this.kind === 'invalid_output';
  }
}

const QUOTA_WORDS = /(quota|exhaust|insufficient|credit|daily|per day|monthly|billing|limit (reached|exceeded) for the (day|month))/i;

/** Transforme un statut HTTP (+ corps) en ProviderError typée. Le corps est tronqué : jamais de secret dans les logs. */
export function classifyHttpError(status: number, body: string, retryAfterSec?: number): ProviderError {
  const snippet = body.replace(/\s+/g, ' ').slice(0, 200);
  if (status === 429) {
    const kind = QUOTA_WORDS.test(body) ? 'quota' : 'rate_limited';
    return new ProviderError(kind, `HTTP 429 ${snippet}`, { status, retryAfterSec });
  }
  if (status === 402) return new ProviderError('quota', `HTTP 402 ${snippet}`, { status, retryAfterSec });
  if (status === 401 || status === 403) return new ProviderError('auth', `HTTP ${status} ${snippet}`, { status });
  if (status === 408) return new ProviderError('timeout', `HTTP 408 ${snippet}`, { status });
  if (status >= 500) return new ProviderError('server', `HTTP ${status} ${snippet}`, { status });
  return new ProviderError('bad_request', `HTTP ${status} ${snippet}`, { status });
}

/** Message d'erreur sûr (sans clé API ni en-têtes) pour ai_logs / ai_provider_status. */
export function safeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/(bearer\s+)[a-z0-9._-]+/gi, '$1***').replace(/(sk|key|token)[-_][a-z0-9]{8,}/gi, '$1-***').slice(0, 300);
}
