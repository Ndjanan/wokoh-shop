import type { ProviderErrorKind } from './errors';
import type { KvLike } from './types';

interface State { failures: number; openUntil: number; probing: boolean }

export interface BreakerLimits {
  threshold: number;
  baseOpenMs: number;
  maxOpenMs: number;
  quotaCooldownMs: number;
  authCooldownMs: number;
}

const KV_PREFIX = 'ai:cb:';
const KV_REFRESH_MS = 10_000;

/**
 * Circuit breaker par fournisseur.
 * - Fermé : on peut appeler. Après `threshold` échecs transitoires de suite → ouvert pour une durée croissante.
 * - Quota / limite (429) / clé invalide : ouverture immédiate (inutile de réessayer tout de suite).
 * - Ouvert expiré → « demi-ouvert » : UNE seule requête de test à la fois.
 * L'état est gardé en mémoire d'isolat (instance partagée au niveau du module) et, quand un circuit s'ouvre,
 * écrit dans KV (1 écriture par ouverture, pas par requête) pour que les autres isolats le voient.
 */
export class CircuitBreaker {
  private states = new Map<string, State>();
  private lastKvRead = 0;

  constructor(private readonly kv?: KvLike) {}

  private get(name: string): State {
    let s = this.states.get(name);
    if (!s) { s = { failures: 0, openUntil: 0, probing: false }; this.states.set(name, s); }
    return s;
  }

  /** Charge depuis KV les circuits ouverts par d'autres isolats (au plus toutes les 10 s). */
  async sync(names: string[], now: number, kv: KvLike | undefined = this.kv): Promise<void> {
    if (!kv || now - this.lastKvRead < KV_REFRESH_MS) return;
    this.lastKvRead = now;
    await Promise.all(
      names.map(async (n) => {
        try {
          const raw = await kv.get(KV_PREFIX + n);
          if (!raw) return;
          const until = Number((JSON.parse(raw) as { openUntil?: number }).openUntil);
          const s = this.get(n);
          if (Number.isFinite(until) && until > s.openUntil) s.openUntil = until;
        } catch { /* KV indisponible : on se contente de l'état local */ }
      })
    );
  }

  canAttempt(name: string, now: number): boolean {
    const s = this.get(name);
    if (now < s.openUntil) return false;
    if (s.openUntil > 0 && s.probing) return false; // une sonde est déjà en cours
    if (s.openUntil > 0) s.probing = true;            // demi-ouvert : on laisse passer une sonde
    return true;
  }

  isOpen(name: string, now: number): boolean {
    return now < this.get(name).openUntil;
  }

  onSuccess(name: string): void {
    const s = this.get(name);
    s.failures = 0; s.openUntil = 0; s.probing = false;
  }

  /** Renvoie la date d'ouverture (ms) si le circuit vient de s'ouvrir, sinon null. */
  onFailure(name: string, kind: ProviderErrorKind, now: number, limits: BreakerLimits, retryAfterSec?: number, kv: KvLike | undefined = this.kv): number | null {
    const s = this.get(name);
    s.probing = false;
    let openMs = 0;
    if (kind === 'quota') openMs = Math.max(limits.quotaCooldownMs, (retryAfterSec ?? 0) * 1000);
    else if (kind === 'rate_limited') openMs = Math.max(retryAfterSec ? retryAfterSec * 1000 : 30_000, 5_000);
    else if (kind === 'auth') openMs = limits.authCooldownMs;
    else if (kind === 'bad_request' || kind === 'unconfigured') return null; // spécifique à la requête : pas une panne
    else {
      s.failures += 1;
      if (s.failures >= limits.threshold) {
        openMs = Math.min(limits.baseOpenMs * 2 ** (s.failures - limits.threshold), limits.maxOpenMs);
      }
    }
    if (openMs <= 0) return null;
    s.openUntil = now + openMs;
    if (kv) {
      // Meilleur effort ; TTL KV minimum = 60 s.
      kv.put(KV_PREFIX + name, JSON.stringify({ openUntil: s.openUntil }), { expirationTtl: Math.max(60, Math.ceil(openMs / 1000)) }).catch(() => undefined);
    }
    return s.openUntil;
  }

  /** Libère une sonde « demi-ouverte » qui n'a finalement pas été lancée (ex. budget de temps épuisé). */
  release(name: string): void {
    this.get(name).probing = false;
  }

  reset(): void {
    this.states.clear();
    this.lastKvRead = 0;
  }
}

/** Instance partagée par isolat : l'état survit entre les requêtes (createAiService est appelé à chaque requête). */
export const sharedBreaker = new CircuitBreaker();
