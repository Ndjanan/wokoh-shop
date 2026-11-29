import type { AiTask, GenerateRequest } from './shared';
import type { AiConfig } from './settings';
import type { KvLike } from './types';

/** Hash SHA-256 hexadécimal (Web Crypto, disponible dans Workers et Node 20+). */
export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Une requête est « cachable » si : cache activé, entrée courte, température basse, pas de contexte de conversation.
 * La clé inclut le commerçant + le prompt système (qui contient ses données) : jamais de fuite entre commerçants.
 */
export function isCacheable(req: GenerateRequest, cfg: AiConfig['cache'], temperature: number): boolean {
  if (!cfg.enabled) return false;
  if (temperature > 0.4) return false;
  const size = req.system.length + req.messages.reduce((n, m) => n + m.content.length, 0);
  return size <= cfg.maxInputChars;
}

export async function cacheKey(req: GenerateRequest, maxTokens: number, temperature: number): Promise<string> {
  const payload = JSON.stringify([req.task, req.businessId ?? '', req.system, req.messages, !!req.json, maxTokens, temperature]);
  return `ai:resp:${await sha256Hex(payload)}`;
}

export function cacheTtl(task: AiTask, cfg: AiConfig['cache']): number {
  return Math.max(60, cfg.ttlSec[task] ?? cfg.defaultTtlSec); // KV impose 60 s minimum
}

export interface CachedResponse { text: string; provider: string; model: string }

export async function readCache(kv: KvLike | undefined, key: string): Promise<CachedResponse | null> {
  if (!kv) return null;
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    const v = JSON.parse(raw) as CachedResponse;
    return typeof v.text === 'string' ? v : null;
  } catch {
    return null;
  }
}

export async function writeCache(kv: KvLike | undefined, key: string, value: CachedResponse, ttlSec: number): Promise<void> {
  if (!kv) return;
  try {
    await kv.put(key, JSON.stringify(value), { expirationTtl: ttlSec });
  } catch { /* le cache est optionnel (quota d'écritures KV) */ }
}
