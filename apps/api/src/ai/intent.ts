import { AiUnavailableError } from './shared';
import type { AiService } from './shared';
import { normalizeJsonText } from './router';
import { buildIntentSystemPrompt, wrapCustomerContent } from './prompts';
import { norm } from './guard';

export type Intent = 'greeting' | 'menu' | 'question' | 'order' | 'appointment' | 'human' | 'stop' | 'other';
export interface IntentResult { intent: Intent; confidence: number; source: 'rules' | 'ai' | 'fallback'; matched?: string[] }

const INTENTS: Intent[] = ['greeting', 'menu', 'question', 'order', 'appointment', 'human', 'stop', 'other'];

// Règles sur texte normalisé (minuscules, sans accents, apostrophes → espace). Français, anglais, pidgin camerounais.
const R = {
  stop: /(^|\b)(stop|arret\w*|unsubscribe|desabonn\w*|desinscri\w*)(\b|$)|ne plus (recevoir|m envoyer|m ecrire)|(arrete|arretez)( de)? (m |me |les )?(envoyer|ecrire|messages?)|(do not|don t|dont) (message|write|text) me|no more messages/,
  human: /(parler|discuter|echanger|joindre|contacter) (a|avec|au) (un |une |le |la |l )?(humain|personne|quelqu un|commercant|patron|vendeur|vendeuse|responsable|agent|conseiller|proprietaire|boss)|(un |une )?(humain|vrai personne|vrai humain|service client|conseiller|agent)\b|passe(z)?(-| )moi (le|un|quelqu)|appel(le|lez)(-| )moi|i (wan|want) (talk|speak) (to|with) (person|human|owner|somebody|someone)|make i (talk|speak)|(la )?patron\b/,
  appointment: /rendez ?vous|\brdv\b|reserv\w*|creneau|disponibilite|appointment|\bbook(ing)?\b|prendre (un )?(rdv|rendez)/,
  order: /(je (veux|voudrais|souhaite|desire|prends|prend|commande|vais prendre)(?! (savoir|connaitre|demander|poser|voir|juste))|j aimerais(?! (savoir|connaitre|demander))|commander|passer (une )?commande|acheter|achete|i (wan|want|go) (buy|order|take|chop)|i wan get|je (le )?prends)/,
  menu: /^(le |la |les )?(menu|catalogue|carte|liste|produits?|articles?|services?|tarifs?|prix)\s*[?!.]*$|(voir|montre\w*|envoie\w*|envoyez|affiche\w*|donne\w*|show|send)\s+(moi\s+)?(le |la |les |votre |vos |ton |tes |the |your )?(menu|catalogue|carte|produits?|articles?|liste)|what do you (sell|have)|qu est ce que vous (vendez|avez)|vous vendez quoi/,
  greeting: /^(bonjour|bonsoir|salut|coucou|hello|hi|hey|yo|cc|bjr|bsr|slt|allo|wesh|good (morning|evening|afternoon)|bonne (journee|soiree)|bonjour a (tous|vous)|salam|how far|how you dey|how body|na so|ca va)\b/,
  question: /\?|(^|\b)(combien|c est quoi|quel(le)?s?|ou est|ou se|quand|comment|pourquoi|est ce que|avez vous|vous avez|y a t il|il y a|prix|tarif|livrez|livraison|horaires?|ouvert|ferme|how much|what|where|when|do you|wetin|weti|how many|na how much|una get|you get)(\b|$)/
};

/** Règles gratuites : on ne dépense un quota IA que pour les cas vraiment ambigus. */
export function detectIntentByRules(raw: string): IntentResult | null {
  const t = norm(raw).replace(/[^a-z0-9?!. ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return { intent: 'other', confidence: 1, source: 'rules' };
  const nWords = t.split(' ').length;
  const hit = (k: keyof typeof R) => R[k].test(t);
  const matched: Intent[] = [];
  if (hit('stop')) return { intent: 'stop', confidence: 1, source: 'rules', matched: ['stop'] }; // obligation légale : jamais d'IA
  if (hit('human')) return { intent: 'human', confidence: 0.95, source: 'rules', matched: ['human'] };
  if (hit('appointment')) matched.push('appointment');
  if (hit('order')) matched.push('order');
  if (hit('menu')) matched.push('menu');
  const isGreeting = hit('greeting');
  const isQuestion = hit('question');
  if (matched.length === 1) {
    const intent = matched[0]!;
    const base = intent === 'menu' ? 0.95 : intent === 'appointment' ? 0.85 : 0.8;
    return { intent, confidence: isQuestion && intent === 'order' ? 0.6 : base, source: 'rules', matched };
  }
  if (matched.length > 1) return { intent: matched[0]!, confidence: 0.5, source: 'rules', matched }; // ambigu → IA
  if (isGreeting && nWords <= 4) return { intent: 'greeting', confidence: 0.95, source: 'rules', matched: ['greeting'] };
  if (isQuestion) return { intent: 'question', confidence: 0.85, source: 'rules', matched: ['question'] };
  if (nWords <= 3) return { intent: 'other', confidence: 0.8, source: 'rules' };
  return null; // texte libre sans indice : décision à l'IA
}

export async function detectIntent(
  ai: AiService | null,
  text: string,
  opts: { businessId?: string; conversationId?: string; useAi?: boolean; minRuleConfidence?: number } = {}
): Promise<IntentResult> {
  const rules = detectIntentByRules(text);
  const min = opts.minRuleConfidence ?? 0.8;
  if (rules && rules.confidence >= min) return rules;
  if (!ai || opts.useAi === false) return rules ?? { intent: 'question', confidence: 0.3, source: 'fallback' };
  try {
    const res = await ai.generate({
      task: 'intent', system: buildIntentSystemPrompt(), json: true, maxTokens: 60, temperature: 0,
      messages: [{ role: 'user', content: wrapCustomerContent(text, 400) }],
      businessId: opts.businessId, conversationId: opts.conversationId
    });
    const json = normalizeJsonText(res.text);
    const o = json ? (JSON.parse(json) as { intent?: string; confidence?: number }) : {};
    if (o.intent && (INTENTS as string[]).includes(o.intent)) {
      // Garde-fou : l'IA ne peut pas déclencher « stop » seule (les règles couvrent les vrais cas).
      const intent = (o.intent === 'stop' ? 'other' : o.intent) as Intent;
      return { intent, confidence: Math.min(1, Math.max(0, Number(o.confidence) || 0.6)), source: 'ai' };
    }
  } catch (e) {
    if (!(e instanceof AiUnavailableError)) throw e;
  }
  return rules ?? { intent: 'question', confidence: 0.3, source: 'fallback' };
}
