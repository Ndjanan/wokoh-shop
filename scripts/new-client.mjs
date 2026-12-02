#!/usr/bin/env node
/**
 * Crée un nouveau client sur la plateforme (même Supabase, déploiement indépendant).
 *
 *   npm run new-client -- --slug maison-kalia --name "Maison Kalia" --owner-email boss@kalia.cm \
 *        --supabase-url https://xxxx.supabase.co --supabase-anon-key eyJ... --site-url https://kalia.workers.dev
 *   npm run new-client -- --slug demo --name Demo --owner-email a@b.c --dry-run        (aucun appel réseau, aucun fichier écrit)
 *
 * Ce que fait le script :
 *   1. valide les données ;
 *   2. appelle la fonction SQL provision_business (idempotente) → UUID de l'entreprise (BUSINESS_ID) ;
 *   3. génère clients/<slug>/ : wrangler.toml (non secret), site.config.ts, theme.css, public/, NEXT_STEPS.md ;
 *
 * SÉCURITÉ : la clé « service role » n'est lue QUE dans l'environnement du shell
 * (SUPABASE_SERVICE_ROLE_KEY). Elle n'est jamais écrite sur le disque ni affichée.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SLUG_RE = /^[a-z0-9]([a-z0-9-]{0,48}[a-z0-9])?$/;

export function parseArgs(argv) {
  const out = { flags: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`Argument inattendu : ${a}`);
    const k = a.slice(2);
    if (k === 'dry-run' || k === 'force') { out.flags.add(k); continue; }
    const v = argv[++i];
    if (v === undefined || v.startsWith('--')) throw new Error(`Valeur manquante pour --${k}`);
    out[k] = v;
  }
  return out;
}

export function validate(o) {
  const errors = [];
  if (!o.slug || !SLUG_RE.test(o.slug)) errors.push('--slug obligatoire : lettres minuscules, chiffres et tirets (ex. maison-kalia).');
  if (!o.name || o.name.trim().length < 2) errors.push('--name obligatoire (nom de l\'entreprise).');
  if (!o['owner-email'] || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(o['owner-email'])) errors.push('--owner-email obligatoire (e-mail du propriétaire : il sera rattaché à sa première connexion).');
  for (const k of ['supabase-url', 'site-url']) if (o[k] && !/^https?:\/\/[^\s]+$/.test(o[k])) errors.push(`--${k} doit être une URL http(s).`);
  return errors;
}

export function renderTemplate(tpl, vars) {
  const out = tpl.replace(/\{\{([A-Z_]+)\}\}/g, (_, k) => (vars[k] ?? `{{${k}}}`));
  return out;
}

export function nextSteps(o, businessId) {
  const s = o.slug;
  return `# Prochaines étapes — ${o.name} (${s})

BUSINESS_ID : \`${businessId}\`

Un client = UN Worker Cloudflare nommé \`${s}\` : site (/), tableau de bord (/admin/) et API/webhooks.

## 1. Cloudflare (tableau de bord web, une seule fois)
- Storage & databases → KV → créer \`${s}-cache\`, copier son ID dans \`clients/${s}/wrangler.toml\` (REPLACE_WITH_KV_ID).
- Queues → créer \`${s}-incoming\` et \`${s}-incoming-dlq\`.

## 2. Fichier clients/${s}/wrangler.toml (seules valeurs à compléter)
KV (étape 1) et SUPABASE_ANON_KEY (clé publique Supabase). L'IA est Workers AI (déjà branché, aucune clé).

## 3. Déployer (connecté à GitHub : un push suffit)
Workers & Pages → le Worker \`${s}\` → Settings → Build :
- Build command  : \`npm run build:all\`
- Deploy command : \`npx wrangler deploy -c clients/${s}/wrangler.toml\`
(En ligne de commande : \`npm run deploy-client -- --slug ${s}\`.)

## 4. Secrets (Worker → Settings → Variables and Secrets → type « Secret »)
SUPABASE_SERVICE_ROLE_KEY, ZERNIO_API_KEY (clé Zernio PROPRE à ce client), ZERNIO_WEBHOOK_SECRET.

## 5. Webhook Zernio
URL à saisir dans le compte Zernio de ce client : \`${o['site-url'] || 'https://<votre-worker>.workers.dev'}/webhooks/zernio\`

## 6. Personnaliser (seuls fichiers à modifier)
- \`clients/${s}/site.config.ts\` : nom, couleurs, WhatsApp, adresse, horaires
- \`clients/${s}/theme.css\` : apparence
- \`clients/${s}/public/\` : logo, favicon, images fixes
- Catalogue, FAQ, horaires : depuis le tableau de bord (/admin) ; relancer un build pour mettre à jour le site.
`;
}

async function provision(o, env) {
  const url = (o['supabase-url'] || env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url) throw new Error('Indiquez --supabase-url (ou SUPABASE_URL dans votre shell).');
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY absente de votre shell : exportez-la pour cette commande (elle n\'est jamais écrite sur le disque).');
  const res = await fetch(`${url}/rest/v1/rpc/provision_business`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      p_slug: o.slug, p_business_name: o.name, p_owner_email: o['owner-email'],
      p_business_type: o.type ?? null, p_phone: o.phone ?? null, p_city: o.city ?? null
    })
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`provision_business a échoué (${res.status}) : ${text.slice(0, 300)}`);
  const id = JSON.parse(text);
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Réponse inattendue de provision_business.');
  return id;
}

export async function run(argv, env = process.env, log = console.log) {
  const o = parseArgs(argv);
  const errors = validate(o);
  if (errors.length) throw new Error(errors.join('\n'));
  const dry = o.flags.has('dry-run');
  const dir = join(ROOT, 'clients', o.slug);
  if (!dry && existsSync(join(dir, 'wrangler.toml')) && !o.flags.has('force')) {
    log(`ℹ clients/${o.slug}/wrangler.toml existe déjà : il est conservé (utilisez --force pour le régénérer).`);
  }
  const businessId = dry ? '00000000-0000-4000-8000-000000000000' : await provision(o, env);
  const vars = {
    SLUG: o.slug, BUSINESS_ID: businessId,
    SUPABASE_URL: o['supabase-url'] || env.SUPABASE_URL || 'https://REPLACE.supabase.co',
    SITE_URL: (o['site-url'] || `https://${o.slug}.workers.dev`).replace(/\/+$/, ''),
    SUPABASE_ANON_KEY: o['supabase-anon-key'] || 'REPLACE_WITH_SUPABASE_ANON_KEY',
    KV_ID: 'REPLACE_WITH_KV_ID'
  };
  const wrangler = renderTemplate(readFileSync(join(ROOT, 'deploy/wrangler.client.template.toml'), 'utf8'), vars);
  const steps = nextSteps(o, businessId);
  if (dry) {
    log('— DRY RUN : rien n\'est écrit, aucun appel réseau —');
    log(`Entreprise : ${o.name} (${o.slug}), propriétaire ${o['owner-email']}`);
    log(`Fichiers qui seraient créés dans clients/${o.slug}/ : wrangler.toml, site.config.ts, theme.css, public/, NEXT_STEPS.md`);
    log('Appel qui serait fait : rpc provision_business (service role, lue dans l\'environnement)');
    return { dry: true, businessId, wrangler, steps };
  }
  mkdirSync(join(dir, 'public'), { recursive: true });
  const fill = (t) => renderTemplate(t, { NAME: o.name, SLUG: o.slug, SITE_URL: vars.SITE_URL, CITY: o.city ?? 'Yaoundé' });
  for (const [tpl, out] of [['deploy/site.config.template.ts', 'site.config.ts'], ['deploy/theme.template.css', 'theme.css']])
    if (!existsSync(join(dir, out))) writeFileSync(join(dir, out), fill(readFileSync(join(ROOT, tpl), 'utf8')));
  const wPath = join(dir, 'wrangler.toml');
  if (!existsSync(wPath) || o.flags.has('force')) writeFileSync(wPath, wrangler);
  writeFileSync(join(dir, 'NEXT_STEPS.md'), steps);
  log(`✔ Entreprise prête : ${businessId}`);
  log(`✔ clients/${o.slug}/wrangler.toml et NEXT_STEPS.md générés. Suivez NEXT_STEPS.md.`);
  return { dry: false, businessId, wrangler, steps };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  run(process.argv.slice(2)).catch((e) => { console.error(`✘ ${e.message}`); process.exit(1); });
}
