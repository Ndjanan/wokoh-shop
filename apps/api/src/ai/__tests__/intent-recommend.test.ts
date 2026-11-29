import { beforeEach, describe, expect, it } from 'vitest';
import { detectIntent, detectIntentByRules } from '../intent';
import { parseBudget, recommendItems, type RecommendItem } from '../recommend';
import { createAiService, MockProvider } from '../index';
import { freshState, makeEnv, MemStore, noSleep } from './helpers';

describe('intention (règles gratuites)', () => {
  const cases: [string, string][] = [
    ['STOP', 'stop'], ['Arrêtez de m\'envoyer des messages', 'stop'], ['je veux me désabonner', 'stop'],
    ['Je veux parler au commerçant', 'human'], ['passez-moi le patron', 'human'], ['i wan talk to person', 'human'],
    ['Bonjour', 'greeting'], ['salut', 'greeting'], ['bsr', 'greeting'],
    ['menu', 'menu'], ['Montre-moi le catalogue', 'menu'], ['catalogue ?', 'menu'],
    ['Je voudrais 2 plats de ndolé', 'order'], ['i wan buy this one', 'order'], ['je commande', 'order'],
    ['Je veux un rendez-vous demain', 'appointment'], ['Vous avez un créneau samedi ?', 'appointment'],
    ['Combien coûte le poulet ?', 'question'], ['Vous livrez à Mvan ?', 'question'], ['how much na?', 'question']
  ];
  it.each(cases)('« %s » → %s', (text, intent) => {
    expect(detectIntentByRules(text)?.intent).toBe(intent);
  });
  it('STOP est toujours reconnu avec certitude maximale, sans IA', () => {
    expect(detectIntentByRules('stop')).toMatchObject({ confidence: 1, source: 'rules' });
  });
  it('« je veux savoir le prix » n\'est pas une commande', () => {
    expect(detectIntentByRules('je veux savoir le prix du poulet')?.intent).not.toBe('order');
  });
  it('envoie à l\'IA seulement les cas ambigus, et l\'IA ne peut jamais déclencher STOP', async () => {
    freshState();
    const p = new MockProvider('p', [{ text: '{"intent":"stop","confidence":0.9}' }]);
    const ai = createAiService(makeEnv(), { store: new MemStore(), providers: [p], breaker: freshState(), sleep: noSleep });
    expect((await detectIntent(ai, 'Bonjour')).source).toBe('rules');
    expect(p.calls).toHaveLength(0);
    const amb = await detectIntent(ai, 'Je voudrais un rendez-vous et aussi commander des plats ?');
    expect(amb.source).toBe('ai');
    expect(amb.intent).toBe('other');
  });
  it('retombe sur les règles quand l\'IA est indisponible', async () => {
    const ai = createAiService(makeEnv(), { store: new MemStore(), providers: [], breaker: freshState(), sleep: noSleep });
    const r = await detectIntent(ai, 'bla bla bla bla bla bla');
    expect(r.source).toBe('fallback');
  });
});

describe('recommandation', () => {
  beforeEach(() => freshState());
  const items: RecommendItem[] = [
    { id: 'a', name: 'Robe wax rouge', priceXaf: 15000, category: 'Robes', description: 'Robe en pagne wax', stockQuantity: 2, isAvailable: true },
    { id: 'b', name: 'Robe simple noire', priceXaf: 8000, category: 'Robes', description: 'Robe noire élégante', stockQuantity: 5, isAvailable: true },
    { id: 'c', name: 'Robe de soirée', priceXaf: 30000, category: 'Robes', description: 'Robe de soirée', stockQuantity: 1, isAvailable: true },
    { id: 'd', name: 'Robe verte', priceXaf: 7000, category: 'Robes', description: 'Robe verte', stockQuantity: 0, isAvailable: false },
    { id: 'e', name: 'Basket', priceXaf: 10000, category: 'Chaussures', description: 'Basket blanche', stockQuantity: 2, isAvailable: true }
  ];
  it('lit le budget dans le texte', () => {
    expect(parseBudget('une robe, budget 10 000 FCFA')).toBe(10000);
    expect(parseBudget('moins de 15k')).toBe(15000);
    expect(parseBudget('une robe')).toBeUndefined();
  });
  it('respecte le budget, exclut l\'indisponible, et utilise les prix des données (jamais ceux du modèle)', async () => {
    const p = new MockProvider('p', [{ text: JSON.stringify({ reasons: { b: 'Élégante pour une soirée', a: 'Coûte 1 000 FCFA seulement' } }) }]);
    const ai = createAiService(makeEnv(), { store: new MemStore(), providers: [p], breaker: freshState(), sleep: noSleep });
    const r = await recommendItems(ai, { items, need: 'une robe élégante, budget 10 000 FCFA' });
    expect(r.outcome).toBe('ok');
    expect(r.picks.map((x) => x.itemId)).toEqual(['b']);      // a et c dépassent, d indisponible
    expect(r.text).toContain('8 000 FCFA');
    expect(r.text).not.toContain('15 000');
  });
  it('rejette une raison qui invente un prix et se rabat sur la description', async () => {
    const p = new MockProvider('p', [{ text: JSON.stringify({ reasons: { b: 'Seulement 1 000 FCFA aujourd\'hui' } }) }]);
    const ai = createAiService(makeEnv(), { store: new MemStore(), providers: [p], breaker: freshState(), sleep: noSleep });
    const r = await recommendItems(ai, { items, need: 'robe', budgetXaf: 10000 });
    expect(r.picks[0]!.reason).toBe('Robe noire élégante');
  });
  it('propose l\'alternative la moins chère quand tout dépasse le budget', async () => {
    const r = await recommendItems(null, { items, need: 'robe wax', budgetXaf: 5000 });
    expect(r.outcome).toBe('over_budget');
    expect(r.cheapest?.itemId).toBe('b');
    expect(r.text).toContain('*Robe');
  });
  it('fonctionne sans IA et avec un classement sémantique fourni', async () => {
    const r = await recommendItems(null, { items, need: 'quelque chose', rankedIds: ['e', 'a'], limit: 2 });
    expect(r.picks.map((p) => p.itemId)).toEqual(['e', 'a']);
  });
});
