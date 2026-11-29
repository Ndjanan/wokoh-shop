import { AiUnavailableError } from './shared';
import { checkOutputSafety, detectInjection, validateGrounded, type BusinessData, type Violation } from './guard';
import { normalizeJsonText } from './router';
import { ANSWER_JSON_INSTRUCTIONS, buildAnswerSystemPrompt, GROUNDING_RULES, SAFE_FALLBACKS, wrapCustomerContent, type Tone } from './prompts';
import type { AiServiceEx } from './types';

/** Texte des consignes internes qui ne doit jamais ressortir (contrôle de fuite). */
const PROTECTED = `${GROUNDING_RULES}\n${ANSWER_JSON_INSTRUCTIONS}`;

export interface AnswerParams {
  businessId?: string;
  conversationId?: string;
  tone: Tone;
  data: BusinessData;
  customerMessage: string;
  history?: { role: 'user' | 'assistant'; content: string }[];
}

export type FallbackReason = 'ai_unavailable' | 'injection' | 'ungrounded' | 'not_found';

export interface AnswerResult {
  text: string;
  /** true = la réponse vient du modèle ET a passé tous les contrôles. */
  grounded: boolean;
  /** true = le moteur devrait proposer de transmettre au commerçant / alimenter la FAQ. */
  hesitated: boolean;
  confidence: number;
  fallbackReason?: FallbackReason;
  violations: Violation[];
  injection: ReturnType<typeof detectInjection>;
  provider?: string;
  model?: string;
}

/**
 * Répond à un client en 3 couches : (1) prompt cloisonné, (2) validation déterministe de la sortie,
 * (3) repli poli (« je transmets au commerçant ») — jamais d'information inventée envoyée au client.
 */
export async function answerCustomer(ai: AiServiceEx, p: AnswerParams): Promise<AnswerResult> {
  const fb = SAFE_FALLBACKS[p.tone];
  const injection = detectInjection(p.customerMessage);
  const base = { injection, violations: [] as Violation[] };

  // Injection grave : on ne dépense même pas d'appel IA.
  if (injection.severity === 'high') {
    return { ...base, text: fb.refusal, grounded: false, hesitated: true, confidence: 0, fallbackReason: 'injection' };
  }

  const system = buildAnswerSystemPrompt(p.data, p.tone);
  const messages = [
    ...(p.history ?? []).slice(-6).map((m) => ({ role: m.role, content: m.role === 'user' ? wrapCustomerContent(m.content) : m.content.slice(0, 600) })),
    { role: 'user' as const, content: wrapCustomerContent(p.customerMessage) }
  ];

  let violations: Violation[] = [];
  let lastLogId: string | null | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    let res;
    try {
      res = await ai.generate({
        task: 'answer', json: true, system: attempt === 0 ? system : `${system}\n\nATTENTION : ta réponse précédente contenait des informations absentes des données (${violations.map((v) => v.value).join(', ')}). Réponds sans elles.`,
        messages, businessId: p.businessId, conversationId: p.conversationId
      });
    } catch (e) {
      if (e instanceof AiUnavailableError) return { ...base, text: fb.unknown, grounded: false, hesitated: true, confidence: 0, fallbackReason: 'ai_unavailable' };
      throw e;
    }
    lastLogId = res.logId;
    const json = normalizeJsonText(res.text);
    let parsed: { found?: boolean; confidence?: number; answer?: string } = {};
    try { parsed = json ? JSON.parse(json) : {}; } catch { /* réponse non exploitable */ }
    const answer = (parsed.answer ?? '').trim();
    if (!answer) { violations = []; continue; }

    violations = [...validateGrounded(answer, p.data).violations, ...checkOutputSafety(answer, PROTECTED)];
    if (violations.length) continue; // 2e essai avec consigne renforcée

    const confidence = Math.min(1, Math.max(0, Number(parsed.confidence) || 0.5));
    const found = parsed.found !== false;
    const hesitated = !found || confidence < 0.6;
    await mark(ai, lastLogId, hesitated, confidence, p.customerMessage);
    return { ...base, text: answer, grounded: true, hesitated, confidence, fallbackReason: found ? undefined : 'not_found', provider: res.provider, model: res.model };
  }

  await mark(ai, lastLogId, true, 0, p.customerMessage);
  return { ...base, violations, text: fb.unknown, grounded: false, hesitated: true, confidence: 0, fallbackReason: 'ungrounded' };
}

async function mark(ai: AiServiceEx, logId: string | null | undefined, hesitated: boolean, confidence: number, question: string): Promise<void> {
  if (!logId) return;
  // La question n'est conservée que si l'IA a hésité (alimente les suggestions de FAQ du commerçant).
  await ai.updateLog(logId, { hesitated, confidence, question: hesitated ? question : undefined });
}
