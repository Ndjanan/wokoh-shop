import { ProviderError } from '../errors';
import type { Provider, ProviderCallResult, ProviderConfig, ProviderRequest } from '../types';
import type { AiTask } from '../shared';

export type MockStep =
  | { text: string; quotaRemaining?: number | null }
  | { error: ProviderError }
  | { hang: true };

/**
 * Fournisseur factice pour les tests (aussi utilisable par les autres zones).
 * `script` est soit une liste d'étapes jouées dans l'ordre (la dernière se répète), soit une fonction.
 */
export class MockProvider implements Provider {
  readonly name: string;
  readonly model: string;
  readonly tier: number;
  readonly weight: number;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly tasks?: AiTask[];
  readonly calls: ProviderRequest[] = [];

  constructor(
    name: string,
    private readonly script: MockStep[] | ((req: ProviderRequest, callIndex: number) => MockStep),
    opts: Partial<Pick<ProviderConfig, 'tier' | 'weight' | 'timeoutMs' | 'maxRetries' | 'model' | 'tasks'>> = {}
  ) {
    this.name = name;
    this.model = opts.model ?? `${name}-model`;
    this.tier = opts.tier ?? 0;
    this.weight = opts.weight ?? 1;
    this.timeoutMs = opts.timeoutMs ?? 1000;
    this.maxRetries = opts.maxRetries ?? 0;
    this.tasks = opts.tasks;
  }

  async generate(req: ProviderRequest): Promise<ProviderCallResult> {
    const i = this.calls.length;
    this.calls.push(req);
    const step = typeof this.script === 'function' ? this.script(req, i) : this.script[Math.min(i, this.script.length - 1)];
    if (!step) throw new ProviderError('server', 'mock sans script');
    if ('error' in step) throw step.error;
    if ('hang' in step) {
      // Ne se termine jamais, sauf si le routeur abandonne via le signal.
      return new Promise<ProviderCallResult>((_, reject) => {
        req.signal.addEventListener('abort', () => reject(new ProviderError('timeout', 'abandonné')));
      });
    }
    return { text: step.text, model: this.model, quotaRemaining: step.quotaRemaining ?? null };
  }
}
