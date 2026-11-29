import { AiUnavailableError } from './shared';
import type { ImageDescription } from './shared';
import { normalizeJsonText } from './router';
import { safeErrorMessage } from './errors';
import { buildDescribeImagePrompt } from './prompts';
import type { ResolvedSettings } from './settings';
import type { AiStore } from './store';
import type { AiBinding, KvLike } from './types';
import { sha256Hex } from './cache';

export const MAX_AUDIO_SEC = 60;
const MAX_AUDIO_BYTES = 3 * 1024 * 1024;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const EMBEDDING_DIM = 1024;
const EMBED_BATCH = 25;
const EMBED_MAX_CHARS = 2000;
const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
export const STT_PROMPT = 'Message vocal d\'un client à un commerce au Cameroun : commande, prix, livraison, Mobile Money, FCFA.';

export interface MediaDeps {
  ai: AiBinding;
  store: AiStore;
  settings: () => Promise<ResolvedSettings>;
  kv?: KvLike;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  waitUntil?: (p: Promise<unknown>) => void;
}

// ---------- utilitaires purs (testés) ----------

export function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

/** Durée d'un fichier Ogg/Opus (format des vocaux WhatsApp) via la position granulaire de la dernière page. */
export function estimateAudioDurationSec(buf: ArrayBuffer): number | undefined {
  const b = new Uint8Array(buf);
  const dv = new DataView(buf);
  const isOgg = b.length > 27 && b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53;
  if (!isOgg) return undefined;
  let last = -1;
  for (let i = b.length - 27; i >= 0; i--) {
    if (b[i] === 0x4f && b[i + 1] === 0x67 && b[i + 2] === 0x67 && b[i + 3] === 0x53) { last = i; break; }
  }
  if (last < 0) return undefined;
  const granule = Number(dv.getBigUint64(last + 6, true));
  if (!Number.isFinite(granule) || granule <= 0) return undefined;
  let preSkip = 0;
  for (let i = 0; i < Math.min(b.length - 12, 200); i++) {
    if (b[i] === 0x4f && b[i + 1] === 0x70 && b[i + 2] === 0x75 && b[i + 3] === 0x73 && b[i + 4] === 0x48) { preSkip = dv.getUint16(i + 10, true); break; }
  }
  return Math.max(0, (granule - preSkip) / 48000);
}

const HALLUCINATIONS = /(sous-?titr|amara\.org|merci d['’]avoir (regard|[ée]cout)|thanks for watching|thank you for watching|abonnez-vous|n['’]oubliez pas de (vous )?abonner|subscribe|♪|\[music\]|\(musique\)|^\s*musique\s*$)/i;

export interface TranscriptionSegment { no_speech_prob?: number; avg_logprob?: number }

/** Vrai si la transcription n'est pas fiable (vide, trop courte, répétitive, hallucinée, autre écriture…). */
export function isLowQualityTranscript(text: string, durationSec?: number, segments?: TranscriptionSegment[]): boolean {
  const t = text.trim();
  if (!t) return true;
  const letters = t.match(/\p{L}/gu) ?? [];
  if (letters.length < 2) return true;
  if (HALLUCINATIONS.test(t) && t.length < 120) return true;
  if (t.toLowerCase().includes(STT_PROMPT.slice(0, 30).toLowerCase())) return true; // écho du prompt sur du silence
  const latin = (t.match(/\p{Script=Latin}/gu) ?? []).length;
  if (latin / letters.length < 0.7) return true; // Whisper hallucine souvent dans une autre écriture sur du bruit
  if (letters.length / t.replace(/\s/g, '').length < 0.5) return true;
  const words = t.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length >= 4 && new Set(words).size / words.length < 0.35) return true;
  if (durationSec !== undefined && durationSec >= 8 && letters.length / durationSec < 0.5) return true;
  if (segments?.length) {
    const ns = segments.map((s) => s.no_speech_prob).filter((x): x is number => typeof x === 'number');
    const lp = segments.map((s) => s.avg_logprob).filter((x): x is number => typeof x === 'number');
    if (ns.length && ns.reduce((a, b) => a + b, 0) / ns.length > 0.6) return true;
    if (lp.length && lp.reduce((a, b) => a + b, 0) / lp.length < -1) return true;
  }
  return false;
}

function packFloats(v: number[]): string {
  return arrayBufferToBase64(new Float32Array(v).buffer);
}
function unpackFloats(s: string): number[] {
  return [...new Float32Array(base64ToArrayBuffer(s))];
}

/** Extrait les vecteurs d'une réponse de modèle d'embedding ({data: number[][]} ou {data:[{embedding}]}). */
export function parseEmbeddingOutput(out: unknown): number[][] {
  const data = (out as { data?: unknown })?.data;
  if (!Array.isArray(data)) throw new Error('réponse d\'embedding inattendue');
  return data.map((d) => (Array.isArray(d) ? (d as number[]) : (d as { embedding: number[] }).embedding));
}

// ---------- appels Workers AI ----------

export class WorkersAiMedia {
  constructor(private readonly d: MediaDeps) {}

  private logOp(task: string, model: string, t0: number, success: boolean, error: unknown): void {
    const p = this.d.store
      .insertLog({ id: crypto.randomUUID(), business_id: null, conversation_id: null, provider: 'workers-ai', model, task, latency_ms: Math.round(this.d.now() - t0), success, error: success ? null : safeErrorMessage(error) })
      .catch(() => undefined);
    if (this.d.waitUntil) this.d.waitUntil(p);
  }

  private async run<T>(task: string, model: string, input: unknown, retries = 1): Promise<T> {
    let lastErr: unknown;
    for (let a = 0; a <= retries; a++) {
      const t0 = this.d.now();
      try {
        const out = (await this.d.ai.run(model, input)) as T;
        this.logOp(task, model, t0, true, null);
        return out;
      } catch (e) {
        lastErr = e;
        this.logOp(task, model, t0, false, e);
        if (a < retries) await this.d.sleep(300 * 2 ** a);
      }
    }
    throw lastErr;
  }

  /** Vocal → texte. Vocal > 60 s ou inexploitable → { text: '', lowQuality: true } (le moteur demande de réessayer/écrire). */
  async transcribe(audio: ArrayBuffer, _mime: string): Promise<{ text: string; durationSec?: number; lowQuality: boolean }> {
    const durationSec = estimateAudioDurationSec(audio);
    if (audio.byteLength === 0 || audio.byteLength > MAX_AUDIO_BYTES || (durationSec !== undefined && durationSec > MAX_AUDIO_SEC)) {
      return { text: '', durationSec, lowQuality: true };
    }
    const { workers } = await this.d.settings();
    try {
      // À VÉRIFIER (doc) : champ `audio` de whisper-large-v3-turbo (schéma « one of ») ; on envoie du base64.
      const out = await this.run<{ text?: string; segments?: TranscriptionSegment[] }>('transcribe', workers.stt, {
        audio: arrayBufferToBase64(audio), task: 'transcribe', vad_filter: true, initial_prompt: STT_PROMPT, condition_on_previous_text: false
      });
      const text = (out.text ?? '').trim();
      return { text, durationSec, lowQuality: isLowQualityTranscript(text, durationSec, out.segments) };
    } catch (e) {
      throw new AiUnavailableError(`Transcription indisponible : ${safeErrorMessage(e)}`);
    }
  }

  async describeImage(image: ArrayBuffer, mime: string): Promise<ImageDescription> {
    if (!IMAGE_MIMES.includes(mime)) throw new AiUnavailableError(`Format d'image non pris en charge : ${mime}`);
    if (image.byteLength === 0 || image.byteLength > MAX_IMAGE_BYTES) throw new AiUnavailableError('Image vide ou trop volumineuse');
    const { workers } = await this.d.settings();
    const dataUrl = `data:${mime};base64,${arrayBufferToBase64(image)}`;
    // À VÉRIFIER (doc) : format du contenu image des modèles vision (ici « image_url » façon OpenAI).
    const input = { messages: [{ role: 'user', content: [{ type: 'text', text: buildDescribeImagePrompt() }, { type: 'image_url', image_url: { url: dataUrl } }] }], max_tokens: 400, temperature: 0.2 };
    let lastErr: unknown;
    for (const model of workers.vision) {
      try {
        const out = await this.run<{ response?: unknown }>('describe_image', model, input, 0);
        const raw = typeof out.response === 'string' ? out.response : JSON.stringify(out.response ?? '');
        return parseImageDescription(raw);
      } catch (e) { lastErr = e; }
    }
    throw new AiUnavailableError(`Description d'image indisponible : ${safeErrorMessage(lastErr)}`);
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (!texts.length) return [];
    const { workers } = await this.d.settings();
    const clean = texts.map((t) => t.replace(/\s+/g, ' ').trim().slice(0, EMBED_MAX_CHARS) || '.');
    const result: number[][] = new Array(clean.length);
    // Cache KV des vecteurs de requêtes courtes (économise des appels pendant les pics).
    const keys = await Promise.all(clean.map((t) => (t.length <= 200 && this.d.kv ? sha256Hex(`${workers.embed}|${t}`).then((h) => `ai:emb:${h}`) : null)));
    const missing: number[] = [];
    await Promise.all(clean.map(async (_, i) => {
      const k = keys[i];
      if (k && this.d.kv) {
        try { const hit = await this.d.kv.get(k); if (hit) { result[i] = unpackFloats(hit); return; } } catch { /* ignore */ }
      }
      missing.push(i);
    }));
    try {
      for (let s = 0; s < missing.length; s += EMBED_BATCH) {
        const idx = missing.slice(s, s + EMBED_BATCH);
        const out = await this.run<unknown>('embed', workers.embed, { text: idx.map((i) => clean[i]) });
        const vecs = parseEmbeddingOutput(out);
        if (vecs.length !== idx.length) throw new Error('nombre de vecteurs inattendu');
        vecs.forEach((v, j) => {
          if (v.length !== EMBEDDING_DIM) throw new Error(`EMBEDDING_DIM_MISMATCH : ${v.length} ≠ ${EMBEDDING_DIM} (ajouter une migration 0201)`);
          const i = idx[j]!;
          result[i] = v;
          const k = keys[i];
          if (k && this.d.kv) this.d.kv.put(k, packFloats(v), { expirationTtl: 7 * 86400 }).catch(() => undefined);
        });
      }
    } catch (e) {
      throw new AiUnavailableError(`Embeddings indisponibles : ${safeErrorMessage(e)}`);
    }
    return result;
  }

  /**
   * Retouche « fond propre / lumière » via un modèle d'édition d'image Workers AI (FLUX.2 klein).
   * Risque : un modèle génératif peut modifier le produit → l'original est toujours conservé (enhanced_storage_path
   * séparé) et le commerçant doit valider. Désactivable : app_settings.ai_config.workersModels.enhanceMode = 'off'.
   */
  async enhanceImage(image: ArrayBuffer, mime: string): Promise<{ data: ArrayBuffer; mime: string }> {
    const { workers } = await this.d.settings();
    if (workers.enhanceMode === 'off') throw new AiUnavailableError('Amélioration d\'image désactivée');
    if (!IMAGE_MIMES.includes(mime)) throw new AiUnavailableError(`Format d'image non pris en charge : ${mime}`);
    if (image.byteLength === 0 || image.byteLength > MAX_IMAGE_BYTES) throw new AiUnavailableError('Image vide ou trop volumineuse');
    try {
      // À VÉRIFIER (doc) : champs multipart de flux-2-klein-4b (prompt, input_image_0…) et format de sortie { image: base64 }.
      const form = new FormData();
      form.append('prompt', 'Same product, unchanged shape, colors and details. Clean plain light background, soft even studio lighting, sharp, well exposed. Do not add or remove anything.');
      form.append('input_image_0', new Blob([image], { type: mime }), 'input');
      const formReq = new Response(form);
      const out = await this.run<{ image?: string }>('enhance_image', workers.enhance, {
        multipart: { body: formReq.body, contentType: formReq.headers.get('content-type') }
      }, 0);
      if (!out.image) throw new Error('réponse sans image');
      return { data: base64ToArrayBuffer(out.image), mime: 'image/png' };
    } catch (e) {
      throw new AiUnavailableError(`Amélioration d'image indisponible : ${safeErrorMessage(e)}`);
    }
  }
}

export function parseImageDescription(raw: string): ImageDescription {
  const json = normalizeJsonText(raw);
  if (json) {
    try {
      const o = JSON.parse(json) as Record<string, unknown>;
      const colors = Array.isArray(o.colors) ? o.colors.filter((c): c is string => typeof c === 'string') : [];
      const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
      const text = s(o.text) || [s(o.garmentOrStyle), colors.join(', '), s(o.style)].filter(Boolean).join(' — ');
      return { garmentOrStyle: s(o.garmentOrStyle), colors, style: s(o.style), occasion: s(o.occasion) || undefined, text };
    } catch { /* retombe sur le texte brut */ }
  }
  return { garmentOrStyle: '', colors: [], style: '', text: raw.replace(/[{}"]/g, '').trim().slice(0, 400) };
}
