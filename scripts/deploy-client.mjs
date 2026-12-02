#!/usr/bin/env node
/**
 * Déploie UN client en ligne de commande (équivalent d'un push si Cloudflare est branché sur GitHub) :
 *   npm run deploy-client -- --slug maison-kalia [--dry-run]
 * = build:all (site + tableau de bord) puis `wrangler deploy` d'UN SEUL Worker (site, /admin, API, webhooks, cron).
 * Aucun secret n'est lu ni écrit ici. Prérequis : `npx wrangler login`.
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseArgs } from './new-client.mjs';
import { readConfig } from './build-all.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function plan(slug, toml) {
  const cfg = readConfig(slug, toml);
  return {
    siteUrl: cfg.siteUrl,
    steps: [
      { label: 'Construire le site et le tableau de bord', env: { CLIENT_SLUG: slug }, cmd: ['node', 'scripts/build-all.mjs'] },
      { label: 'Déployer le Worker (site, /admin, API, webhooks, cron)', env: {}, cmd: ['npx', 'wrangler', 'deploy', '-c', `clients/${slug}/wrangler.toml`] }
    ]
  };
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!o.slug || !/^[a-z0-9-]+$/.test(o.slug)) throw new Error('--slug obligatoire.');
  const file = join(ROOT, 'clients', o.slug, 'wrangler.toml');
  if (!existsSync(file)) throw new Error(`clients/${o.slug}/wrangler.toml introuvable : lancez d'abord npm run new-client.`);
  const { steps } = plan(o.slug, readFileSync(file, 'utf8'));
  const dry = o.flags.has('dry-run');
  for (const s of steps) {
    console.log(`\n▶ ${s.label}\n  ${s.cmd.join(' ')}`);
    if (dry) continue;
    const r = spawnSync(s.cmd[0], s.cmd.slice(1), { cwd: ROOT, env: { ...process.env, ...s.env }, stdio: 'inherit', shell: process.platform === 'win32' });
    if (r.status !== 0) throw new Error(`Échec : ${s.cmd.join(' ')}`);
  }
  console.log(dry ? "\n(dry-run : rien n'a été déployé)" : '\n✔ Déploiement terminé.');
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { main(); } catch (e) { console.error(`✘ ${e.message}`); process.exit(1); }
}
