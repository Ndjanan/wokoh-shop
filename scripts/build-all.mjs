#!/usr/bin/env node
/**
 * Construit TOUT ce que sert le Worker d'un client dans .build/public :
 *   /        site vitrine (Astro, données lues dans l'API du Worker si elle répond, sinon données de démonstration)
 *   /admin/  tableau de bord (React)
 *
 *   npm run build:all                      (un seul dossier clients/<slug>/ → il est choisi automatiquement)
 *   CLIENT_SLUG=wokoh-shop npm run build:all
 *
 * Lit clients/<slug>/wrangler.toml : SUPABASE_URL, SUPABASE_ANON_KEY (clé PUBLIQUE), PUBLIC_DASHBOARD_URL, CORS_ORIGIN (1re = site).
 * Aucun secret n'est lu ici. Sert aussi de « Build command » à Cloudflare (Workers Builds).
 */
import { readFileSync, readdirSync, existsSync, mkdirSync, rmSync, cpSync, appendFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const tomlVar = (toml, k) => (toml.match(new RegExp(`^${k}\\s*=\\s*"([^"]*)"`, 'm')) ?? [])[1];

export function pickSlug(env = process.env, clientsDir = join(ROOT, 'clients')) {
  if (env.CLIENT_SLUG) return env.CLIENT_SLUG;
  const found = readdirSync(clientsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_') && existsSync(join(clientsDir, d.name, 'wrangler.toml'))).map((d) => d.name);
  if (found.length === 1) return found[0];
  throw new Error(found.length ? `Plusieurs clients (${found.join(', ')}) : définissez CLIENT_SLUG.` : 'Aucun dossier clients/<slug>/wrangler.toml : lancez d\'abord npm run new-client.');
}

/** Vérifie la configuration du client ; renvoie les valeurs utiles au build. */
export function readConfig(slug, toml) {
  const f = `clients/${slug}/wrangler.toml`;
  const missing = ['BUSINESS_ID', 'SUPABASE_URL', 'SUPABASE_ANON_KEY'].filter((k) => !tomlVar(toml, k) || /REPLACE/.test(tomlVar(toml, k)));
  if (missing.length) throw new Error(`${f} : à renseigner : ${missing.join(', ')}.`);
  if (/REPLACE_WITH_KV_ID/.test(toml)) throw new Error(`${f} : l'identifiant KV n'est pas renseigné (REPLACE_WITH_KV_ID).`);
  const siteUrl = ((tomlVar(toml, 'CORS_ORIGIN') ?? '').split(',')[0] || '').trim().replace(/\/+$/, '');
  if (!siteUrl) throw new Error(`${f} : CORS_ORIGIN (1re URL = le site) manquant.`);
  return { siteUrl, supabaseUrl: tomlVar(toml, 'SUPABASE_URL'), anonKey: tomlVar(toml, 'SUPABASE_ANON_KEY'), brand: tomlVar(toml, 'BRAND_NAME') };
}

const sh = (cmd, args, cwd, env) => {
  const r = spawnSync(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error(`Échec : ${cmd} ${args.join(' ')}`);
};

async function apiAnswers(url) {
  try { const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(8000) }); const j = await r.json().catch(() => ({})); return r.ok && j.ok === true; } catch { return false; }
}

async function main() {
  const slug = pickSlug();
  const cfg = readConfig(slug, readFileSync(join(ROOT, 'clients', slug, 'wrangler.toml'), 'utf8'));
  const out = join(ROOT, '.build', 'public');
  rmSync(join(ROOT, '.build'), { recursive: true, force: true }); mkdirSync(out, { recursive: true });

  // 1. Site : le catalogue vient de l'API du Worker. Au tout premier déploiement elle n'existe pas encore :
  //    on construit alors avec les données de démonstration ; relancez le build après le premier déploiement.
  const live = await apiAnswers(cfg.siteUrl);
  console.log(live ? `▶ Site : catalogue lu depuis ${cfg.siteUrl}` : `▶ Site : API injoignable (${cfg.siteUrl}/health) → données de DÉMONSTRATION. Relancez le build après le 1er déploiement.`);
  const pub = join(ROOT, 'clients', slug, 'public');
  if (existsSync(pub)) cpSync(pub, join(ROOT, 'apps/site/public'), { recursive: true });
  sh('npm', ['run', 'build'], join(ROOT, 'apps/site'), { CLIENT_SLUG: slug, SITE_URL: cfg.siteUrl, PUBLIC_API_URL: live ? cfg.siteUrl : '' });
  cpSync(join(ROOT, 'apps/site/dist'), out, { recursive: true });

  // 2. Tableau de bord sous /admin/ (même origine que l'API : pas de CORS, VITE_API_URL vide)
  console.log('▶ Tableau de bord');
  sh('npm', ['run', 'build'], join(ROOT, 'apps/dashboard'), {
    DASHBOARD_BASE: '/admin/', VITE_API_URL: '', VITE_SUPABASE_URL: cfg.supabaseUrl, VITE_SUPABASE_ANON_KEY: cfg.anonKey, ...(cfg.brand ? { VITE_BRAND_NAME: cfg.brand } : {})
  });
  const admin = join(out, 'admin');
  cpSync(join(ROOT, 'apps/dashboard/dist'), admin, { recursive: true });
  // _headers / _redirects ne sont lus qu'à la racine : on retire ceux du tableau de bord et on ajoute son cache.
  rmSync(join(admin, '_headers'), { force: true }); rmSync(join(admin, '_redirects'), { force: true });
  const headers = join(out, '_headers');
  appendFileSync(headers, `${existsSync(headers) ? '\n' : ''}/admin/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n/admin/*\n  X-Frame-Options: DENY\n`);
  console.log(`✔ Prêt dans .build/public (site + /admin/). Déployez avec : npx wrangler deploy -c clients/${slug}/wrangler.toml`);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(`✘ ${e.message}`); process.exit(1); });
