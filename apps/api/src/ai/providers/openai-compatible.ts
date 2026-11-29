import { classifyHttpError, ProviderError } from '../errors';
import type { Provider, ProviderCallResult, ProviderConfig, ProviderRequest } from '../types';

export interface OpenAiCompatibleOptions {
  config: ProviderConfig;
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}

/**
 * Fournisseur « OpenAI-compatible » : POST {baseUrl}/chat/completions avec Authorization: Bearer.
 *
 * À VÉRIFIER (doc freellm) : le format ci-dessous est le standard OpenAI Chat Completions, que tous les
 * agrégateurs de quotas gratuits connus exposent. Points non confirmés pour VOTRE instance freellm :
 *   - le nom du modèle « auto » (ou un autre alias de routage) ;
 *   - la prise en charge de `response_format: {type:"json_object"}` ;
 *   - les en-têtes de quota (x-ratelimit-*) et Retry-After.
 * Voir QUESTIONS_OUVERTES.md.
 */
export class OpenAiCompatibleProvider implements Provider {
  readonly name: string;
  readonly model: string;
  readonly tier: number;
  readonly weight: number;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly tasks?: ProviderConfig['tasks'];
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: OpenAiCompatibleOptions) {
    const c = opts.config;
    this.name = c.name;
    this.model = c.model;
    this.tier = c.tier;
    this.weight = c.weight;
    this.timeoutMs = c.timeoutMs;
    this.maxRetries = c.maxRetries;
    this.tasks = c.tasks;
    this.baseUrl = assertSafeBaseUrl(opts.baseUrl).replace(/\/+$/, '');
    this.apiKey = opts.apiKey;
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  async generate(req: ProviderRequest): Promise<ProviderCallResult> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: [{ role: 'system', content: req.system }, ...req.messages],
      max_tokens: req.maxTokens,
      temperature: req.temperature,
      stream: false
    };
    if (req.json) body.response_format = { type: 'json_object' };

    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify(body),
        signal: req.signal
      });
    } catch (err) {
      if (req.signal.aborted) throw new ProviderError('timeout', 'délai dépassé');
      throw new ProviderError('network', `erreur réseau : ${(err as Error).message}`);
    }

    const retryAfter = parseRetryAfter(res.headers.get('retry-after'));
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw classifyHttpError(res.status, text, retryAfter);
    }

    let data: unknown;
    try {
      data = await res.json();
    } catch {
      throw new ProviderError('invalid_output', 'réponse non JSON');
    }
    const text = extractChatText(data);
    if (!text) throw new ProviderError('invalid_output', 'réponse vide');

    return {
      text,
      model: extractModel(data) ?? this.model,
      // À VÉRIFIER (doc freellm) : noms exacts des en-têtes de quota.
      quotaRemaining: toIntOrNull(res.headers.get('x-ratelimit-remaining-requests') ?? res.headers.get('x-ratelimit-remaining')),
      quotaResetAt: null
    };
  }
}

/** Refuse http:// (sauf localhost) : la clé API ne doit jamais circuler en clair. */
export function assertSafeBaseUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ProviderError('unconfigured', 'URL de base invalide');
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) {
    throw new ProviderError('unconfigured', 'URL de base non sécurisée (https requis)');
  }
  return url;
}

function parseRetryAfter(v: string | null): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 3600) : undefined;
}

function toIntOrNull(v: string | null): number | null {
  if (v == null) return null;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}

function extractModel(data: unknown): string | undefined {
  const m = (data as { model?: unknown })?.model;
  return typeof m === 'string' ? m : undefined;
}

/** Extrait le texte de choices[0].message.content (chaîne ou liste de parties). */
export function extractChatText(data: unknown): string {
  const content = (data as { choices?: { message?: { content?: unknown } }[] })?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((p) => (typeof p === 'string' ? p : typeof (p as { text?: unknown })?.text === 'string' ? (p as { text: string }).text : ''))
      .join('')
      .trim();
  }
  return '';
}
