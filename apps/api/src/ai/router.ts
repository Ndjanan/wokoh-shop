import { AiUnavailableError } from './shared';
import type { AiTask, GenerateRequest } from './shared';
import { CircuitBreaker, type BreakerLimits } from './breaker';
import { cacheKey, cacheTtl, isCacheable, readCache, writeCache } from './cache';
import { ProviderError, safeErrorMessage } from './errors';
import type { ResolvedSettings } from './settings';
import type { AiLogRow, AiStore, ProviderStatusRow } from './store';
import type { GenerateResultEx, KvLike, Provider, ProviderCallResult, ProviderRequest } from './types';

export interface RouterDeps {
  store: AiStore;
  settings: () => Promise<ResolvedSettings>;
  providers: () => Promise<Provider[]>;
  kv?: KvLike;
  breaker: CircuitBreaker;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
  /** ctx.waitUntil du Worker : si fourni, les écritures (logs, statut, cache) ne retardent pas la réponse. */
  waitUntil?: (p: Promise<unknown>) => void;
}

const DEFAULT_TEMPERATURE: Record<AiTask, number> = {
  intent: 0, faq_match: 0, slot_filling: 0.1, answer: 0.3, recommend: 0.3, summarize: 0.2
};

// ---- états partagés par isolat (survivent entre les requêtes) ----
const pendingLogs = new Map<string, Promise<unknown>>();
const statusMemory = new Map<string, { at: number; status: ProviderStatusRow['status'] }>();
const SUCCESS_STATUS_EVERY_MS = 5 * 60_000;
const FAILURE_STATUS_EVERY_MS = 20_000;

export function resetRouterState(): void {
  pendingLogs.clear();
  statusMemory.clear();
}

/** Attend la fin d'une insertion ai_logs en cours (utilisé avant de la compléter). */
export async function flushLog(logId: string): Promise<void> {
  const p = pendingLogs.get(logId);
  if (p) await p.catch(() => undefined);
}

export class AiRouter {
  constructor(private readonly d: RouterDeps) {}

  async generate(req: GenerateRequest): Promise<GenerateResultEx> {
    if (!req.system?.trim()) throw new Error('generate(): `system` est obligatoire');
    if (!req.messages?.length) throw new Error('generate(): `messages` ne peut pas être vide');

    const settings = await this.d.settings();
    const limits = settings.config.limits;
    const maxTokens = Math.max(16, Math.min(req.maxTokens ?? limits.maxTokensByTask[req.task], limits.hardMaxTokens));
    const temperature = req.temperature ?? DEFAULT_TEMPERATURE[req.task];
    const start = this.d.now();

    // 1) Cache KV : mêmes questions courtes → aucune consommation de quota.
    const useCache = isCacheable(req, settings.config.cache, temperature);
    const key = useCache ? await cacheKey(req, maxTokens, temperature) : '';
    if (useCache) {
      const hit = await readCache(this.d.kv, key);
      if (hit) return { text: hit.text, provider: hit.provider, model: hit.model, latencyMs: this.d.now() - start, cached: true, logId: null };
    }

    // 2) Choix et ordre des fournisseurs.
    const all = await this.d.providers();
    await this.d.breaker.sync(all.map((p) => p.name), this.d.now());
    const ordered = this.order(all, req.task);
    if (!ordered.length) throw new AiUnavailableError('Aucun fournisseur IA disponible (tous en pause ou non configurés).');

    const breakerLimits: BreakerLimits = {
      threshold: limits.breakerThreshold, baseOpenMs: limits.breakerBaseOpenMs, maxOpenMs: limits.breakerMaxOpenMs,
      quotaCooldownMs: limits.quotaCooldownMs, authCooldownMs: limits.authCooldownMs
    };
    const lastErrors: string[] = [];

    // 3) Bascule : on essaie chaque fournisseur à tour de rôle jusqu'à un succès.
    outer: for (const provider of ordered) {
      if (this.d.now() - start >= limits.totalBudgetMs - 500) break; // budget de temps global épuisé
      if (!this.d.breaker.canAttempt(provider.name, this.d.now())) continue;

      const attempts = 1 + provider.maxRetries;
      for (let a = 0; a < attempts; a++) {
        const remaining = limits.totalBudgetMs - (this.d.now() - start);
        if (remaining < 500) { if (a === 0) this.d.breaker.release(provider.name); break outer; }
        const t0 = this.d.now();
        try {
          const result = await this.callWithTimeout(provider, {
            task: req.task, system: req.system, messages: req.messages, json: !!req.json, maxTokens, temperature
          }, Math.min(provider.timeoutMs, remaining));

          let text = result.text;
          if (req.json) {
            const cleaned = normalizeJsonText(text);
            if (cleaned == null) throw new ProviderError('invalid_output', 'JSON invalide');
            text = cleaned;
          }
          const latencyMs = this.d.now() - t0;
          this.d.breaker.onSuccess(provider.name);
          const logId = this.log(req, provider, result.model, latencyMs, true, null);
          await this.defer(this.reportStatus({
            provider: provider.name, model: provider.model, status: 'ok',
            quota_remaining: result.quotaRemaining ?? null, quota_reset_at: result.quotaResetAt ?? null,
            last_success_at: new Date(this.d.now()).toISOString()
          }, 'success'));
          if (useCache) {
            await this.defer(writeCache(this.d.kv, key, { text, provider: provider.name, model: result.model }, cacheTtl(req.task, settings.config.cache)));
          }
          return { text, provider: provider.name, model: result.model, latencyMs, logId, cached: false };
        } catch (e) {
          const err = toProviderError(e);
          const latencyMs = this.d.now() - t0;
          lastErrors.push(`${provider.name}: ${err.kind}`);
          this.log(req, provider, provider.model, latencyMs, false, `${err.kind}: ${safeErrorMessage(err)}`);
          const openedUntil = this.d.breaker.onFailure(provider.name, err.kind, this.d.now(), breakerLimits, err.retryAfterSec, this.d.kv);
          await this.defer(this.reportStatus(statusFromFailure(provider, err, openedUntil, this.d.now()), 'failure'));
          const canRetry = err.retryable && a < attempts - 1 && !this.d.breaker.isOpen(provider.name, this.d.now());
          if (!canRetry) break; // → fournisseur suivant
          await this.d.sleep(this.backoff(a, limits.retryBaseMs, limits.retryMaxMs));
        }
      }
    }
    throw new AiUnavailableError(`Tous les fournisseurs IA ont échoué (${lastErrors.join(', ') || 'aucun disponible'}).`);
  }

  /** Palier par palier ; dans un palier, tirage pondéré sans remise (poids plus fort = plus souvent en premier). */
  private order(all: Provider[], task: AiTask): Provider[] {
    const now = this.d.now();
    const eligible = all.filter((p) => (!p.tasks || p.tasks.includes(task)) && !this.d.breaker.isOpen(p.name, now));
    const tiers = [...new Set(eligible.map((p) => p.tier))].sort((x, y) => x - y);
    const out: Provider[] = [];
    for (const t of tiers) {
      const group = eligible
        .filter((p) => p.tier === t)
        .map((p) => ({ p, k: Math.pow(Math.max(this.d.random(), 1e-12), 1 / Math.max(p.weight, 0.01)) }))
        .sort((x, y) => y.k - x.k);
      out.push(...group.map((g) => g.p));
    }
    return out;
  }

  private backoff(attempt: number, base: number, max: number): number {
    const exp = Math.min(max, base * 2 ** attempt);
    return Math.round(exp * (0.5 + this.d.random() / 2)); // jitter 50–100 %
  }

  private async callWithTimeout(p: Provider, req: Omit<ProviderRequest, 'signal'>, ms: number): Promise<ProviderCallResult> {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { ctrl.abort(); reject(new ProviderError('timeout', `délai de ${ms} ms dépassé`)); }, ms);
    });
    try {
      return await Promise.race([p.generate({ ...req, signal: ctrl.signal }), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async defer(p: Promise<unknown>): Promise<void> {
    if (this.d.waitUntil) this.d.waitUntil(p.catch(() => undefined));
    else await p.catch(() => undefined);
  }

  /** Écrit une ligne ai_logs (fire-and-forget) et renvoie son id. Un échec d'écriture ne casse jamais l'appel IA. */
  private log(req: GenerateRequest, p: Provider, model: string, latencyMs: number, success: boolean, error: string | null): string {
    const id = crypto.randomUUID();
    const row: AiLogRow = {
      id, business_id: req.businessId ?? null, conversation_id: req.conversationId ?? null,
      provider: p.name, model, task: req.task, latency_ms: Math.round(latencyMs), success, error
    };
    const pending = this.d.store.insertLog(row).catch((e) => console.warn('[ai] ai_logs insert a échoué', safeErrorMessage(e)));
    pendingLogs.set(id, pending);
    pending.finally(() => setTimeout(() => pendingLogs.delete(id), 30_000));
    if (this.d.waitUntil) this.d.waitUntil(pending);
    return id;
  }

  /** Met à jour ai_provider_status, avec limitation de fréquence pour ne pas saturer Supabase pendant les pics. */
  private async reportStatus(row: ProviderStatusRow, outcome: 'success' | 'failure'): Promise<void> {
    const now = this.d.now();
    const prev = statusMemory.get(row.provider);
    const every = outcome === 'success' ? SUCCESS_STATUS_EVERY_MS : FAILURE_STATUS_EVERY_MS;
    const changed = !prev || prev.status !== row.status;
    if (prev && !changed && now - prev.at < every) return;
    statusMemory.set(row.provider, { at: now, status: row.status });
    try {
      await this.d.store.upsertProviderStatus(row);
    } catch (e) {
      console.warn('[ai] ai_provider_status upsert a échoué', safeErrorMessage(e));
    }
  }
}

function statusFromFailure(p: Provider, err: ProviderError, openedUntil: number | null, now: number): ProviderStatusRow {
  const status: ProviderStatusRow['status'] =
    err.kind === 'quota' ? 'quota_exhausted' : err.kind === 'auth' || openedUntil ? 'down' : 'degraded';
  return {
    provider: p.name, model: p.model, status,
    quota_remaining: err.kind === 'quota' ? 0 : undefined,
    quota_reset_at: err.kind === 'quota' && openedUntil ? new Date(openedUntil).toISOString() : undefined,
    last_error: safeErrorMessage(`${err.kind}: ${err.message}`)
  };
}

export function toProviderError(e: unknown): ProviderError {
  if (e instanceof ProviderError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  if (e instanceof Error && e.name === 'AbortError') return new ProviderError('timeout', 'requête interrompue');
  return new ProviderError('server', msg);
}

/** Retire les ``` éventuels, extrait le premier objet/tableau JSON et le valide. Renvoie null si invalide. */
export function normalizeJsonText(text: string): string | null {
  const unfenced = text.replace(/```(?:json)?/gi, '').trim();
  const start = unfenced.search(/[\[{]/);
  if (start < 0) return null;
  const open = unfenced[start]!;
  const close = open === '{' ? '}' : ']';
  const end = unfenced.lastIndexOf(close);
  if (end <= start) return null;
  const candidate = unfenced.slice(start, end + 1);
  try {
    JSON.parse(candidate);
    return candidate;
  } catch {
    return null;
  }
}
