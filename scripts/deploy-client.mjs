#!/usr/bin/env node
/**
 * Déploie UN client : son Worker (API + webhooks + cron), son site vitrine et son tableau de bord (Cloudflare Pages).
 *   npm run deploy-client -- --slug maison-kalia [--only api|site|dashboard] [--dry-run]
 * Lit clients/<slug>/wrangler.toml (BUSINESS_ID, CORS_ORIGIN, SUPABASE_URL...). Aucun secret n'est lu ni écrit ici.
 * Prérequis : être connecté à Cloudflare (`npx wrangler login`) et avoir créé les projets Pages <slug>-site et <slug>-admin.
 */
import { readFileSync, existsSync, cpSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseArgs } from './new-client.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tomlVar = (toml, k) => (toml.match(new RegExp(`^${k}\\s*=\\s*"([^"]*)"`, 'm')) ?? [])[1];

export function plan(slug, toml, only) {
  const must = ['BUSINESS_ID', 'SUPABASE_URL', 'PUBLIC_DASHBOARD_URL'].filter((k) => !tomlVar(toml, k));
  if (must.length) throw new Error(`clients/${slug}/wrangler.toml : variables manquantes : ${must.join(', ')}`);
  if (/REPLACE_WITH_KV_ID/.test(toml)) throw new Error(`clients/${slug}/wrangler.toml : KV_ID non renseigné (voir NEXT_STEPS.md, étape 1).`);
  const cors = (tomlVar(toml, 'CORS_ORIGIN') ?? '').split(',');
  const siteUrl = cors[0]; const dashUrl = tomlVar(toml, 'PUBLIC_DASHBOARD_URL');
  const apiUrl = process.env.CLIENT_API_URL || `https://${slug}-api.${process.env.CF_WORKERS_SUBDOMAIN || 'REPLACE-SUBDOMAIN'}.workers.dev`;
  const steps = [];
  if (!only || only === 'api') steps.push({ label: 'Worker (API, webhooks, cron)', cwd: 'apps/api', env: {}, cmd: ['npx', 'wrangler', 'deploy', '-c', `../../clients/${slug}/wrangler.toml`] });
  if (!only || only === 'site') steps.push({ label: 'Site vitrine', cwd: 'apps/site', env: { CLIENT_SLUG: slug, PUBLIC_API_URL: apiUrl, SITE_URL: siteUrl }, prepare: { copy: [`clients/${slug}/public`, 'apps/site/public'] }, build: ['npm', 'run', 'build'], cmd: ['npx', 'wrangler', 'pages', 'deploy', 'dist', '--project-name', `${slug}-site`] });
  if (!only || only === 'dashboard') steps.push({ label: 'Tableau de bord', cwd: 'apps/dashboard', env: { VITE_API_URL: apiUrl, VITE_SUPABASE_URL: tomlVar(toml, 'SUPABASE_URL') }, build: ['npm', 'run', 'build'], cmd: ['npx', 'wrangler', 'pages', 'deploy', 'dist', '--project-name', `${slug}-admin`] });
  return { steps, apiUrl, siteUrl, dashUrl };
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!o.slug || !/^[a-z0-9-]+$/.test(o.slug)) throw new Error('--slug obligatoire.');
  const file = join(ROOT, 'clients', o.slug, 'wrangler.toml');
  if (!existsSync(file)) throw new Error(`clients/${o.slug}/wrangler.toml introuvable : lancez d'abord npm run new-client.`);
  const { steps } = plan(o.slug, readFileSync(file, 'utf8'), o.only);
  const dry = o.flags.has('dry-run');
  for (const s of steps) {
    console.log(`\n▶ ${s.label}`);
    const envShown = Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join(' ');
    if (s.prepare?.copy) console.log(`  copie ${s.prepare.copy[0]} → ${s.prepare.copy[1]} (si le dossier existe)`);
    for (const c of [s.build, s.cmd].filter(Boolean)) console.log(`  (${s.cwd}) ${envShown} ${c.join(' ')}`.replace('  ', ' '));
    if (dry) continue;
    if (s.prepare?.copy && existsSync(join(ROOT, s.prepare.copy[0]))) cpSync(join(ROOT, s.prepare.copy[0]), join(ROOT, s.prepare.copy[1]), { recursive: true });
    const env = { ...process.env, ...s.env };
    for (const c of [s.build, s.cmd].filter(Boolean)) {
      const r = spawnSync(c[0], c.slice(1), { cwd: join(ROOT, s.cwd), env, stdio: 'inherit' });
      if (r.status !== 0) throw new Error(`Échec : ${c.join(' ')}`);
    }
  }
  console.log(dry ? '\n(dry-run : rien n\'a été déployé)' : '\n✔ Déploiement terminé.');
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { main(); } catch (e) { console.error(`✘ ${e.message}`); process.exit(1); }
}
