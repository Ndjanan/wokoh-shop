/**
 * Worker Cloudflare (un déploiement = UNE entreprise cliente, voir docs/ARCHITECTURE_MULTI_TENANT.md).
 *
 *   /                  site vitrine ; /admin/ tableau de bord (fichiers statiques, binding ASSETS)
 *   /webhooks/zernio   WhatsApp entrant (signature vérifiée → file d'attente)      — whatsapp/
 *   /api/business/*    tableau de bord de l'entreprise (JWT + appartenance + rôle) — routes/business/
 *   /public/*          API publique du site vitrine (données publiées uniquement)  — routes/public/
 *   queue              moteur conversationnel (messages WhatsApp entrants)         — engine/
 *   scheduled          tâches planifiées (rappels de rendez-vous, rétention)         — cron/
 */
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AppEnv, Bindings } from './env';
import { isUuid } from './db/businesses';
import { whatsappRoutes } from './whatsapp/routes';
import { businessRoutes } from './routes/business';
import { publicRoutes } from './routes/public';
import { handleQueueBatch } from './engine/queue';
import { handleScheduled } from './cron';

const app = new Hono<AppEnv>();

// Configuration invalide = on refuse de servir (mieux qu'un déploiement qui mélangerait les entreprises).
app.use('*', async (c, next) => {
  if (c.env.BUSINESS_ID && !isUuid(c.env.BUSINESS_ID)) {
    return c.json({ error: { code: 'config_invalide', message: 'Configuration du déploiement invalide.' } }, 500);
  }
  await next();
});

app.use('*', async (c, next) => {
  await cors({
    // CORS_ORIGIN : une ou plusieurs origines séparées par des virgules (tableau de bord ET site vitrine du client)
    origin: (origin) => ((c.env.CORS_ORIGIN || 'http://localhost:5173').split(',').map((o) => o.trim()).includes(origin) ? origin : null),
    allowHeaders: ['Content-Type', 'Authorization'],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    maxAge: 600
  })(c, next);
});

app.get('/health', (c) => c.json({ ok: true, timestamp: new Date().toISOString() }));

app.route('/webhooks/zernio', whatsappRoutes);
app.route('/api/business', businessRoutes);
app.route('/public', publicRoutes);

// Un seul Worker sert tout : l'API ci-dessus, puis les fichiers statiques (site à la racine, tableau de bord sous /admin/).
// Les fichiers existants sont servis par Cloudflare SANS exécuter le Worker ; on ne passe ici que pour le reste.
const API_PREFIXES = ['/api/', '/public/', '/webhooks/'];
app.notFound(async (c) => {
  const path = new URL(c.req.url).pathname;
  const isApi = API_PREFIXES.some((p) => path.startsWith(p));
  if (!isApi && c.env.ASSETS && (c.req.method === 'GET' || c.req.method === 'HEAD')) {
    // Application monopage du tableau de bord : toute route /admin/... inconnue renvoie son index.html
    if (path === '/admin' || path.startsWith('/admin/')) return c.env.ASSETS.fetch(new URL('/admin/index.html', c.req.url));
    const page = await c.env.ASSETS.fetch(new URL('/404.html', c.req.url));
    return new Response(page.body, { status: 404, headers: page.headers });
  }
  return c.json({ error: { code: 'introuvable', message: 'Route introuvable.' } }, 404);
});
app.onError((err, c) => {
  console.error('Unhandled API error', err);
  return c.json({ error: { code: 'erreur_interne', message: 'Une erreur est survenue. Veuillez réessayer.' } }, 500);
});

export default {
  fetch: app.fetch,
  queue: (batch: MessageBatch<any>, env: Bindings, ctx: ExecutionContext) => handleQueueBatch(batch, env, ctx),
  scheduled: (event: ScheduledController, env: Bindings, ctx: ExecutionContext) => handleScheduled(event, env, ctx)
};
