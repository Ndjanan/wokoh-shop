import { describe, expect, it } from 'vitest';
import type { AiService } from '@template/shared';
import { createAiService, type AiEnv } from '../index';
import { freshState, makeEnv, MemStore } from './helpers';

/** Vérifications de compilation : les vrais types Cloudflare et le contrat commun sont acceptés tels quels. */
type RealBindingsLike = { AI: Ai; CACHE: KVNamespace; SUPABASE_URL: string; SUPABASE_SERVICE_ROLE_KEY: string; FREELLM_BASE_URL: string; FREELLM_API_KEY: string; APP_ENV: string; OTHER: string };
const _envCompat = (b: RealBindingsLike): AiEnv => b;
void _envCompat;

describe('contrat commun', () => {
  it('createAiService(env) satisfait AiService', () => {
    freshState();
    const svc: AiService = createAiService(makeEnv(), { store: new MemStore(), providers: [] });
    expect(Object.keys(svc).sort()).toEqual(['describeImage', 'embed', 'enhanceImage', 'generate', 'transcribe', 'updateLog']);
  });
});
