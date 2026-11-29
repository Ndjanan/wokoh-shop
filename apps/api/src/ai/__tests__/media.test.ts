import { beforeEach, describe, expect, it } from 'vitest';
import { AiUnavailableError, createAiService } from '../index';
import { arrayBufferToBase64, base64ToArrayBuffer, estimateAudioDurationSec, isLowQualityTranscript, parseImageDescription } from '../media';
import { freshState, makeEnv, MemStore, noSleep, vec } from './helpers';

/** Fabrique un faux fichier Ogg/Opus de `sec` secondes (en-tête OpusHead + dernière page avec granule). */
function fakeOgg(sec: number, preSkip = 312): ArrayBuffer {
  const b = new Uint8Array(120);
  b.set([0x4f, 0x67, 0x67, 0x53], 0);
  b.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64], 28);
  new DataView(b.buffer).setUint16(28 + 10, preSkip, true);
  b.set([0x4f, 0x67, 0x67, 0x53], 80);
  new DataView(b.buffer).setBigUint64(80 + 6, BigInt(Math.round(sec * 48000) + preSkip), true);
  return b.buffer;
}

describe('transcription', () => {
  let store: MemStore;
  beforeEach(() => { freshState(); store = new MemStore(); });
  const svc = (run: (m: string, i: any) => Promise<unknown>) => createAiService(makeEnv({ run }), { store, providers: [], sleep: noSleep });

  it('calcule la durée d\'un vocal Ogg/Opus', () => {
    expect(estimateAudioDurationSec(fakeOgg(12.5))).toBeCloseTo(12.5, 1);
    expect(estimateAudioDurationSec(new Uint8Array([1, 2, 3]).buffer)).toBeUndefined();
  });

  it('transcrit un vocal normal', async () => {
    const ai = svc(async () => ({ text: ' Bonjour, je voudrais deux plats de ndolé s\'il vous plaît ' }));
    const r = await ai.transcribe(fakeOgg(6), 'audio/ogg');
    expect(r).toMatchObject({ text: 'Bonjour, je voudrais deux plats de ndolé s\'il vous plaît', lowQuality: false });
    expect(r.durationSec).toBeCloseTo(6, 0);
  });

  it('refuse (sans appel au modèle) un vocal de plus de 60 s', async () => {
    let called = false;
    const r = await svc(async () => { called = true; return { text: 'x' }; }).transcribe(fakeOgg(75), 'audio/ogg');
    expect(r).toMatchObject({ text: '', lowQuality: true });
    expect(called).toBe(false);
  });

  it('marque la qualité faible : vide, hallucination, répétition, autre écriture, bruit', async () => {
    for (const text of ['', ' ', 'Sous-titrage ST\' 501', 'Merci d\'avoir regardé cette vidéo !', 'ok ok ok ok ok ok ok ok', '这是一个测试的语音消息内容', '...', '♪♪']) {
      expect(isLowQualityTranscript(text), JSON.stringify(text)).toBe(true);
    }
    expect(isLowQualityTranscript('oui')).toBe(false);
    expect(isLowQualityTranscript('Je veux commander', 3, [{ no_speech_prob: 0.9 }])).toBe(true);
    const r = await svc(async () => ({ text: 'Sous-titrage Société Radio-Canada' })).transcribe(fakeOgg(5), 'audio/ogg');
    expect(r.lowQuality).toBe(true);
  });

  it('lève AiUnavailableError si le modèle échoue (le moteur demandera d\'écrire)', async () => {
    await expect(svc(async () => { throw new Error('boom'); }).transcribe(fakeOgg(5), 'audio/ogg')).rejects.toBeInstanceOf(AiUnavailableError);
  });
});

describe('vision', () => {
  beforeEach(() => freshState());
  it('parse la description JSON, avec repli sur le texte brut', () => {
    expect(parseImageDescription('{"garmentOrStyle":"robe wax","colors":["rouge","jaune"],"style":"traditionnel","occasion":"mariage","text":"Robe wax rouge et jaune"}'))
      .toEqual({ garmentOrStyle: 'robe wax', colors: ['rouge', 'jaune'], style: 'traditionnel', occasion: 'mariage', text: 'Robe wax rouge et jaune' });
    expect(parseImageDescription('Une jolie robe rouge.').text).toBe('Une jolie robe rouge.');
  });
  it('essaie le modèle suivant quand le premier échoue, et rejette les formats non pris en charge', async () => {
    const models: string[] = [];
    const ai = createAiService(makeEnv({ run: async (m) => { models.push(m); if (models.length === 1) throw new Error('indispo'); return { response: '{"garmentOrStyle":"tresses","colors":[],"style":"africain","text":"Tresses africaines"}' }; } }), { store: new MemStore(), providers: [], sleep: noSleep });
    const d = await ai.describeImage(new Uint8Array([1, 2, 3]).buffer, 'image/jpeg');
    expect(d.garmentOrStyle).toBe('tresses');
    expect(models).toHaveLength(2);
    await expect(ai.describeImage(new ArrayBuffer(4), 'image/gif')).rejects.toBeInstanceOf(AiUnavailableError);
  });
});

describe('embeddings', () => {
  beforeEach(() => freshState());
  it('renvoie des vecteurs de 1024 dimensions, par lots, avec cache KV des requêtes', async () => {
    let calls = 0;
    const env = makeEnv({ run: async (_m, i) => { calls++; return { shape: [i.text.length, 1024], data: i.text.map(() => vec([1])) }; } });
    const ai = createAiService(env, { store: new MemStore(), providers: [], sleep: noSleep });
    const out = await ai.embed(['robe rouge', 'chaussures']);
    expect(out).toHaveLength(2);
    expect(out[0]).toHaveLength(1024);
    await ai.embed(['robe rouge']); // servi par KV
    expect(calls).toBe(1);
    await ai.embed(Array.from({ length: 60 }, (_, i) => `texte ${i}`));
    expect(calls).toBe(1 + 3); // 60 textes → 3 lots de 25 max
  });
  it('refuse un modèle qui ne sort pas 1024 dimensions', async () => {
    const env = makeEnv({ run: async () => ({ data: [[0.1, 0.2]] }) });
    const ai = createAiService(env, { store: new MemStore(), providers: [], sleep: noSleep });
    await expect(ai.embed(['x'])).rejects.toThrow(/EMBEDDING_DIM_MISMATCH/);
  });
  it('base64 aller-retour', () => {
    const b = new Uint8Array([0, 1, 2, 250, 255]).buffer;
    expect([...new Uint8Array(base64ToArrayBuffer(arrayBufferToBase64(b)))]).toEqual([0, 1, 2, 250, 255]);
  });
});

describe('amélioration d\'image', () => {
  beforeEach(() => freshState());
  it('décode l\'image renvoyée, et lève AiUnavailableError si le modèle échoue ou est désactivé', async () => {
    const png = arrayBufferToBase64(new Uint8Array([137, 80, 78, 71]).buffer);
    const ok = createAiService(makeEnv({ run: async () => ({ image: png }) }), { store: new MemStore(), providers: [], sleep: noSleep });
    const r = await ok.enhanceImage(new Uint8Array([1, 2]).buffer, 'image/jpeg');
    expect(r.mime).toBe('image/png');
    expect(new Uint8Array(r.data)[0]).toBe(137);
    const ko = createAiService(makeEnv({ run: async () => { throw new Error('x'); } }), { store: new MemStore(), providers: [], sleep: noSleep });
    await expect(ko.enhanceImage(new Uint8Array([1]).buffer, 'image/jpeg')).rejects.toBeInstanceOf(AiUnavailableError);
    freshState();
    const store = new MemStore(); store.settings.set('ai_config', { workersModels: { enhanceMode: 'off' } });
    const off = createAiService(makeEnv({ run: async () => ({ image: png }) }), { store, providers: [], sleep: noSleep });
    await expect(off.enhanceImage(new Uint8Array([1]).buffer, 'image/jpeg')).rejects.toBeInstanceOf(AiUnavailableError);
  });
});
