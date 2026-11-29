import { ProviderError } from '../errors';
import type { AiBinding, Provider, ProviderCallResult, ProviderConfig, ProviderRequest } from '../types';

/**
 * Fournisseur de TEXTE via le binding Workers AI (`env.AI.run`). Sert de secours quand les quotas
 * gratuits de freellm sont épuisés : il ne dépend d'aucun compte externe.
 * Format (doc Cloudflare, modèles « Text Generation ») : entrée { messages, max_tokens, temperature },
 * sortie { response: string } — certains modèles renvoient le format OpenAI { choices[0].message.content }.
 */
export class WorkersAiTextProvider implements Provider {
  readonly name: string;
  readonly model: string;
  readonly tier: number;
  readonly weight: number;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly tasks?: ProviderConfig['tasks'];

  constructor(private readonly ai: AiBinding, config: ProviderConfig) {
    this.name = config.name;
    this.model = config.model;
    this.tier = config.tier;
    this.weight = config.weight;
    this.timeoutMs = config.timeoutMs;
    this.maxRetries = config.maxRetries;
    this.tasks = config.tasks;
  }

  async generate(req: ProviderRequest): Promise<ProviderCallResult> {
    let out: unknown;
    try {
      out = await this.ai.run(this.model, {
        messages: [{ role: 'system', content: req.system }, ...req.messages],
        max_tokens: req.maxTokens,
        temperature: req.temperature
      });
    } catch (err) {
      throw mapWorkersAiError(err);
    }
    const text = extractWorkersAiText(out);
    if (!text) throw new ProviderError('invalid_output', 'réponse vide');
    return { text, model: this.model };
  }
}

export function extractWorkersAiText(out: unknown): string {
  const o = out as { response?: unknown; choices?: { message?: { content?: unknown } }[] } | null;
  if (typeof o?.response === 'string') return o.response.trim();
  if (o?.response && typeof o.response === 'object') return JSON.stringify(o.response); // mode JSON : objet déjà parsé
  const c = o?.choices?.[0]?.message?.content;
  return typeof c === 'string' ? c.trim() : '';
}

/** Les erreurs du binding n'ont pas de statut HTTP fiable : on se base sur le message. */
export function mapWorkersAiError(err: unknown): ProviderError {
  const msg = err instanceof Error ? err.message : String(err);
  if (/(quota|neurons|daily|limit)/i.test(msg) && /(exceed|reach|exhaust|allocation)/i.test(msg)) return new ProviderError('quota', msg.slice(0, 200));
  if (/(429|rate)/i.test(msg)) return new ProviderError('rate_limited', msg.slice(0, 200));
  if (/(timeout|timed out)/i.test(msg)) return new ProviderError('timeout', msg.slice(0, 200));
  if (/(3040|capacity|busy|overload|5\d\d)/i.test(msg)) return new ProviderError('server', msg.slice(0, 200));
  return new ProviderError('server', msg.slice(0, 200));
}
