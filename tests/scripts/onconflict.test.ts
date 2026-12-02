// Garde-fou : chaque `upsert(..., { onConflict: "a,b" })` du code doit correspondre EXACTEMENT à une contrainte/index UNIQUE
// (non partiel) ou à une clé primaire de la table visée, déclarée dans supabase/migrations. Sinon Postgres répond
// « no unique or exclusion constraint matching the ON CONFLICT specification » (ex. webhook Zernio qui renvoyait 503).
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === '__tests__' || f === 'node_modules' ? [] : walk(p)) : p.endsWith('.ts') ? [p] : []; });
const norm = (cols: string) => cols.split(',').map((c) => c.trim().replace(/"/g, '')).filter(Boolean).sort().join(',');

// ---- contraintes uniques déclarées dans les migrations ----
const sql = readdirSync(join(root, 'supabase/migrations')).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(join(root, 'supabase/migrations', f), 'utf8')).join('\n');
const uniques = new Map<string, Set<string>>();
const add = (table: string, cols: string) => { (uniques.get(table) ?? uniques.set(table, new Set()).get(table)!).add(norm(cols)); };
for (const m of sql.matchAll(/create table (?:if not exists )?public\.(\w+)\s*\(([\s\S]*?)\n\);/gi)) {
  const [, table, body] = m;
  for (const line of body.split('\n')) {
    const l = line.trim().replace(/--.*$/, '');
    let x: RegExpMatchArray | null;
    if ((x = l.match(/^(?:constraint \w+ )?(?:unique|primary key)\s*\(([^)]+)\)/i))) add(table, x[1]);
    else if ((x = l.match(/^(\w+)\s+[\w\s().,'\[\]:]*?\b(?:primary key|unique)\b/i)) && !/^(constraint|foreign|check|unique|primary)$/i.test(x[1])) add(table, x[1]);
  }
}
for (const m of sql.matchAll(/create unique index (?:if not exists )?\w+\s+on public\.(\w+)\s*\(([^)]+)\)\s*(where)?/gi)) if (!m[3]) add(m[1], m[2]);
for (const m of sql.matchAll(/alter table public\.(\w+)\s+add constraint \w+\s+(?:unique|primary key)\s*\(([^)]+)\)/gi)) add(m[1], m[2]);

// ---- appels onConflict dans le code ----
const calls: { file: string; table: string; cols: string }[] = [];
for (const f of walk(join(root, 'apps/api/src'))) {
  const src = readFileSync(f, 'utf8');
  for (const m of src.matchAll(/onConflict:\s*["']([^"']+)["']/g)) {
    const before = src.slice(Math.max(0, m.index! - 1500), m.index!);
    const froms = [...before.matchAll(/\.from\(\s*["'](\w+)["']\s*\)/g)];
    const table = froms.length ? froms[froms.length - 1][1] : '?';
    calls.push({ file: f.replace(root + '/', ''), table, cols: m[1] });
  }
}

describe('onConflict ↔ contraintes UNIQUE des migrations', () => {
  it('au moins un upsert est analysé', () => { expect(calls.length).toBeGreaterThan(3); });
  for (const c of calls) {
    it(`${c.file} : ${c.table}(${c.cols})`, () => {
      expect(c.table, 'table non trouvée avant onConflict').not.toBe('?');
      expect(uniques.get(c.table) ?? new Set(), `aucune contrainte UNIQUE exacte (${c.cols}) sur public.${c.table}`).toContain(norm(c.cols));
    });
  }
});
