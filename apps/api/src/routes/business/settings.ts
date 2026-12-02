import { Hono } from 'hono';
import { z } from 'zod';
import { beginWhatsappConnection, botAccess, diagnoseWhatsapp, ensureWhatsappWebhook, whatsappStatus } from './adapters';
import { resolveBusinessAccess } from '../../db/businesses';
import { db, ok, parseBody, unwrap, unwrapCount, type Ctx } from './http';
import { ApiError, type BusinessEnv, type Row } from './types';
import { optionalHttpsUrl, optionalPhone, optionalText } from './validators';

/** Routes accessibles avec un simple compte connecté (le commerce n'existe peut-être pas encore) : requireAuth. */
export const accountRoutes = new Hono<BusinessEnv>();
/** Routes réservées à un commerçant existant : requireBusiness. */
export const settingsRoutes = new Hono<BusinessEnv>();

const STAFF_ROLES = ['admin', 'support', 'finance', 'super_admin'];
// Valeurs de connection_status considérées comme « WhatsApp connecté » — À VÉRIFIER avec IA-2 (QUESTIONS_OUVERTES.md).
const CONNECTED = ['connected', 'active', 'open'];
const isConnected = (wa: Row | null) => !!wa && CONNECTED.includes(String(wa.connection_status));

const businessOut = (m: Row) => ({
  id: m.id, business_name: m.business_name, business_type: m.business_type ?? null, phone: m.phone ?? null, city: m.city ?? null, address: m.address ?? null,
  tone: m.tone ?? 'amical', momo_number: m.momo_number ?? null, payment_link: m.payment_link ?? null, payment_instructions: m.payment_instructions ?? null,
  levels_enabled: m.levels_enabled ?? { faq: true, catalog: true, ai: true }
});
const botOut = (b: Row) => ({ id: b.id, name: b.name ?? null, welcome_message: b.welcome_message ?? null, is_enabled: !!b.is_enabled, status: b.status ?? 'draft', paused_reason: b.paused_reason ?? null });
const waOut = (wa: Row | null) => (wa ? { phone_number: wa.phone_number ?? null, connection_status: wa.connection_status ?? null, connected: isConnected(wa) } : null);

/** Entreprise de l'utilisateur, résolue par appartenance (business_users) et confinée à BUSINESS_ID du déploiement. */
async function loadAccount(c: Ctx, userId: string) {
  const access = await resolveBusinessAccess(db(c), userId, { deploymentBusinessId: c.env.BUSINESS_ID || null });
  if (!access.ok) return { business: null, bot: null, wa: null, role: null as string | null };
  const business = unwrap(await db(c).from('businesses').select('*').eq('id', access.access.id).is('deleted_at', null).maybeSingle(), 'me:business') as Row | null;
  if (!business) return { business: null, bot: null, wa: null, role: null as string | null };
  const bot = unwrap(await db(c).from('bots').select('*').eq('business_id', business.id).maybeSingle(), 'me:bot') as Row | null;
  const waRows = unwrap(await db(c).from('whatsapp_accounts').select('*').eq('business_id', business.id).order('created_at', { ascending: false }).limit(1), 'me:wa') as Row[];
  return { business, bot, wa: waRows[0] ?? null, role: access.access.role as string };
}

// ---------- GET /me : tout ce dont l'application a besoin au démarrage + progression du parcours guidé ----------
accountRoutes.get('/me', async (c) => {
  const userId = c.var.userId;
  const profile = unwrap(await db(c).from('profiles').select('role').eq('id', userId).maybeSingle(), 'me:profile') as Row | null;
  const role = String(profile?.role ?? 'member');
  const { business, bot, wa, role: businessRole } = await loadAccount(c, userId);
  if (!business) {
    return ok(c, { user_id: userId, role, business_role: null, is_staff: STAFF_ROLES.includes(role), business: null, bot: null, whatsapp: null, onboarding: { steps: null, completed: 0, total: 6, done: false } });
  }
  const [products, faqs] = await Promise.all([
    unwrapCount(await db(c).from('catalog_items').select('id', { count: 'exact', head: true }).eq('business_id', business.id).is('deleted_at', null), 'me:products'),
    unwrapCount(await db(c).from('faqs').select('id', { count: 'exact', head: true }).eq('business_id', business.id), 'me:faqs')
  ]);
  const steps = {
    business: true,
    payment: !!(business.momo_number || business.payment_link || business.payment_instructions),
    product: products > 0,
    faq: faqs > 0,
    whatsapp: isConnected(wa),
    activated: !!bot?.is_enabled
  };
  const completed = Object.values(steps).filter(Boolean).length;
  return ok(c, {
    user_id: userId, role, business_role: businessRole, is_staff: STAFF_ROLES.includes(role),
    business: businessOut(business), bot: bot ? botOut(bot) : null, whatsapp: waOut(wa),
    onboarding: { steps, completed, total: 6, done: completed === 6 }
  });
});

// ---------- POST /register : étape 1 du parcours (nom du commerce). Idempotent. ----------
const registerSchema = z.object({
  business_name: z.string().trim().min(2).max(80),
  business_type: optionalText(60).optional(),
  city: optionalText(60).optional(),
  phone: optionalPhone.optional()
}).strict();

accountRoutes.post('/register', async (c) => {
  // Un déploiement client est lié à UNE entreprise créée par l'opérateur : pas d'inscription libre.
  if (c.env.BUSINESS_ID) throw new ApiError(403, 'inscription_desactivee', "Les inscriptions sont fermées sur ce site. Utilisez l'adresse e-mail communiquée à votre prestataire.");
  const body = await parseBody(c, registerSchema);
  const userId = c.var.userId;
  const existing = await loadAccount(c, userId);
  if (existing.business) return ok(c, { business: businessOut(existing.business), created: false });

  // le profil est normalement créé à l'inscription ; on le garantit sans jamais toucher à un rôle existant
  unwrap(await db(c).from('profiles').upsert({ id: userId }, { onConflict: 'id', ignoreDuplicates: true }), 'register:profile');
  const business = unwrap(
    await db(c).from('businesses').insert({ ...body, owner_user_id: userId, tone: 'amical', levels_enabled: { faq: true, catalog: true, ai: true } }).select('*').single(), 'register:business'
  ) as Row;
  // le propriétaire devient membre « owner » (le trigger SQL le fait aussi ; ici on l'assure explicitement)
  // (le trigger SQL a déjà pu créer la ligne : une violation d'unicité 23505 est normale et ignorée)
  const mem = await db(c).from('business_users').insert({ business_id: business.id, user_id: userId, role: 'owner' });
  if (mem.error && (mem.error as { code?: string }).code !== '23505') unwrap(mem, 'register:membership');
  unwrap(
    await db(c).from('bots').insert({
      business_id: business.id, name: body.business_name, status: 'draft', is_enabled: false,
      welcome_message: `Bonjour 👋 Bienvenue chez ${body.business_name} ! Comment puis-je vous aider ?`
    }), 'register:bot'
  );
  return ok(c, { business: businessOut(business), created: true }, undefined, 201);
});

// ---------- Paramètres du bot ----------
const settingsSchema = z.object({
  business: z.object({
    business_name: z.string().trim().min(2).max(80),
    business_type: optionalText(60),
    phone: optionalPhone,
    city: optionalText(60),
    address: optionalText(200),
    tone: z.enum(['formel', 'amical', 'decontracte']),
    momo_number: optionalPhone,
    payment_link: optionalHttpsUrl,
    payment_instructions: optionalText(500),
    levels_enabled: z.object({ faq: z.boolean(), catalog: z.boolean(), ai: z.boolean() }).strict()
  }).partial().strict().optional(),
  bot: z.object({ name: z.string().trim().min(1).max(60), welcome_message: z.string().trim().min(1).max(500) }).partial().strict().optional()
}).strict().refine((v) => v.business || v.bot, 'Rien à modifier');

settingsRoutes.get('/settings', async (c) => {
  const { business, bot, wa } = await loadAccount(c, c.var.userId);
  if (!business) throw new ApiError(404, 'introuvable', 'Commerce introuvable.');
  return ok(c, { business: businessOut(business), bot: bot ? botOut(bot) : null, whatsapp: waOut(wa) });
});

settingsRoutes.patch('/settings', async (c) => {
  const body = await parseBody(c, settingsSchema);
  const mid = c.var.businessId;
  let business: Row | null = null;
  let bot: Row | null = null;
  if (body.business && Object.keys(body.business).length) {
    business = unwrap(await db(c).from('businesses').update(body.business).eq('id', mid).select('*').single(), 'settings:business') as Row;
  }
  if (body.bot && Object.keys(body.bot).length) {
    bot = unwrap(await db(c).from('bots').update(body.bot).eq('business_id', mid).select('*').single(), 'settings:bot') as Row;
  }
  const fresh = await loadAccount(c, c.var.userId);
  return ok(c, { business: businessOut(business ?? fresh.business!), bot: bot ?? fresh.bot ? botOut((bot ?? fresh.bot)!) : null });
});

// ---------- Interrupteur du bot ----------
// Raisons de pause que le commerçant peut lever lui-même en réessayant (le contrôle d'accès du bot tranche ensuite).
const SELF_RESUMABLE = [null, '', 'business', 'not_connected'];
const ACCESS_MESSAGE: Record<string, string> = {
  paused: 'Votre assistant est en pause. Contactez votre prestataire.',
  not_connected: "Connectez d'abord votre numéro WhatsApp pour activer votre assistant."
};

settingsRoutes.patch('/bot/enabled', async (c) => {
  const { enabled } = await parseBody(c, z.object({ enabled: z.boolean() }).strict());
  const mid = c.var.businessId;
  const bot = unwrap(await db(c).from('bots').select('*').eq('business_id', mid).maybeSingle(), 'bot:get') as Row | null;
  if (!bot) throw new ApiError(404, 'introuvable', 'Assistant introuvable.');

  if (!enabled) {
    const patch: Row = { is_enabled: false };
    if (bot.status === 'active') { patch.status = 'paused'; patch.paused_reason = 'business'; }
    const row = unwrap(await db(c).from('bots').update(patch).eq('id', bot.id).eq('business_id', mid).select('*').single(), 'bot:disable') as Row;
    return ok(c, botOut(row));
  }

  if (bot.status === 'paused' && !SELF_RESUMABLE.includes(bot.paused_reason ?? null)) {
    throw new ApiError(409, 'bot_suspendu', ACCESS_MESSAGE.paused);
  }
  const { wa } = await loadAccount(c, c.var.userId);
  if (!isConnected(wa)) throw new ApiError(409, 'whatsapp_non_connecte', ACCESS_MESSAGE.not_connected);

  // On active d'abord, puis on interroge le contrôle d'accès ; s'il refuse, on revient en arrière.
  const row = unwrap(await db(c).from('bots').update({ is_enabled: true, status: 'active', paused_reason: null }).eq('id', bot.id).eq('business_id', mid).select('*').single(), 'bot:enable') as Row;
  const access = await botAccess(c.env, bot.id);
  if (!access.allowed) {
    unwrap(await db(c).from('bots').update({ is_enabled: bot.is_enabled, status: bot.status, paused_reason: bot.paused_reason ?? null }).eq('id', bot.id).eq('business_id', mid), 'bot:rollback');
    throw new ApiError(409, `acces_${access.reason ?? 'refuse'}`, ACCESS_MESSAGE[access.reason ?? 'paused'] ?? ACCESS_MESSAGE.paused);
  }
  return ok(c, botOut(row));
});

// ---------- Connexion WhatsApp (IA-2) ----------
settingsRoutes.post('/whatsapp/connect', async (c) => {
  try {
    const { url, connected } = await beginWhatsappConnection(c.env, { businessId: c.var.businessId });
    // Numéro relié : on s'assure aussi que Zernio nous envoie les messages (sinon l'assistant resterait muet).
    if (connected) await ensureWhatsappWebhook(c.env, new URL(c.req.url).origin, true).catch((e) => console.error(JSON.stringify({ level: 'error', scope: 'business-api', action: 'wa-webhook', message: String(e) })));
    return ok(c, { url, connected });
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', scope: 'business-api', action: 'wa-connect', message: String(e) }));
    throw new ApiError(502, 'connexion_impossible', 'Impossible de lancer la connexion WhatsApp pour le moment. Réessayez dans un instant.');
  }
});

settingsRoutes.get('/whatsapp/status', async (c) => {
  try {
    const s = await whatsappStatus(c.env, { businessId: c.var.businessId });
    return ok(c, { connected: s.connected, status: s.status, phone_number: s.phoneNumber ?? null });
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', scope: 'business-api', action: 'wa-status', message: String(e) }));
    throw new ApiError(502, 'statut_indisponible', "Impossible de vérifier la connexion WhatsApp pour le moment.");
  }
});

/** Répare la réception des messages : crée / réactive le webhook Zernio vers ce Worker. `{ force: true }` = vérification immédiate. */
settingsRoutes.post('/whatsapp/webhook', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { force?: boolean };
  try {
    const r = await ensureWhatsappWebhook(c.env, new URL(c.req.url).origin, body?.force === true);
    return ok(c, r ? { checked: true, action: r.action } : { checked: false });
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', scope: 'business-api', action: 'wa-webhook', message: String(e) }));
    throw new ApiError(502, 'webhook_impossible', "Impossible de configurer la réception des messages pour le moment. Vérifiez la clé Zernio et le secret du webhook dans Cloudflare.");
  }
});

/** Diagnostic de la chaîne WhatsApp → assistant (lecture seule) : dit quel maillon est en panne et quoi faire. */
settingsRoutes.get('/whatsapp/diagnostic', async (c) => {
  try {
    return ok(c, { steps: await diagnoseWhatsapp(c.env, c.var.businessId, new URL(c.req.url).origin) });
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', scope: 'business-api', action: 'wa-diagnostic', message: String(e) }));
    throw new ApiError(502, 'diagnostic_impossible', 'Diagnostic indisponible pour le moment. Réessayez dans un instant.');
  }
});
