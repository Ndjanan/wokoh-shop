import { describe, expect, it } from 'vitest';
import { createLogger, maskPhone, sanitize, scrubString } from '../logger';

function capture() {
  const lines: Record<string, unknown>[] = [];
  const log = createLogger({ level: 'debug', sink: (_l, line) => lines.push(JSON.parse(line)) });
  return { lines, log };
}

describe('logger', () => {
  it('masque les numéros', () => {
    expect(maskPhone('+237670000011')).toBe('+2376••••••11');
    expect(maskPhone('+237670000011')).not.toContain('70000');
  });

  it('masque téléphone par clé et dans le texte libre', () => {
    const { lines, log } = capture();
    log.info('message reçu de +237670000011', { from: '+237670000011', phone: '237670000011' });
    const l = lines[0]!;
    expect(JSON.stringify(l)).not.toContain('670000011');
    expect(JSON.stringify(l)).not.toContain('70000011');
  });

  it('caviarde les secrets quelle que soit la valeur', () => {
    const out = sanitize({
      apiKey: 'sk-123', SUPABASE_SERVICE_ROLE_KEY: 'abc', headers: { Authorization: 'Bearer xyz' },
      webhook_secret: 's', nested: { password: 'p' }
    }) as Record<string, any>;
    expect(JSON.stringify(out)).not.toMatch(/sk-123|abc|xyz|"s"|"p"/);
    expect(out.apiKey).toBe('[REDACTED]');
  });

  it('ne journalise pas le texte des clients, seulement sa longueur', () => {
    const out = sanitize({ body: 'Bonjour je veux une robe', question: 'prix ?' }) as Record<string, string>;
    expect(out.body).toBe('[texte:24 car.]');
    expect(out.question).toBe('[texte:6 car.]');
  });

  it('retire JWT et Bearer dans une chaîne', () => {
    const jwt = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl';
    expect(scrubString(`token ${jwt} fin`)).not.toContain('eyJ');
    expect(scrubString('Authorization: Bearer abc.def.ghi')).toContain('Bearer [REDACTED]');
  });

  it('ne casse ni UUID ni dates ISO', () => {
    const uuid = 'a0000000-0000-4000-8000-000000000001';
    const date = '2026-11-19T10:00:00Z';
    expect(scrubString(`${uuid} ${date} 2026-11-19`)).toBe(`${uuid} ${date} 2026-11-19`);
  });

  it('sérialise les erreurs et respecte le niveau', () => {
    const lines: string[] = [];
    const log = createLogger({ level: 'warn', sink: (_l, s) => lines.push(s) });
    log.info('ignoré');
    log.error('boum', { error: new Error('échec pour +237670000011') });
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('670000011');
  });

  it('child ajoute le contexte', () => {
    const { lines, log } = capture();
    log.child({ requestId: 'r1' }).info('x');
    expect(lines[0]!.requestId).toBe('r1');
  });
});
