/**
 * Webhook entrant Zernio — monté par l'intégrateur sur `/webhooks/zernio` (export figé : `whatsappRoutes`).
 *
 * Ordre des opérations (exigences : sécurité, idempotence, réponse rapide < 5 s côté Zernio) :
 *   1. lire le corps BRUT et vérifier la signature HMAC → sinon 401, rien n'est écrit ;
 *   2. enregistrer l'événement dans `webhook_events` (unique provider+event_id) AVANT de répondre ;
 *   3. normaliser, puis déposer un `IncomingJob` dans la Queue `INCOMING_MESSAGES` ;
 *   4. répondre 200 tout de suite. Le traitement lourd (IA, envois) se fait dans le consommateur de la Queue.
 * Les doublons (livraison « au moins une fois ») sont ignorés si déjà traités, ré-enfilés sinon.
 */
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { Hono } from "hono";
import type { Bindings } from "../env";
import type { IncomingJob } from "../../../../packages/shared/src/contracts";
import { getSupabaseAdmin } from "../auth";
import { normalizePhone } from "../lib";
import { makeNormalizer, type PhoneNormalizer } from "./phone";
import { createSupabaseWhatsappStore, type AccountRow, type WhatsappStore } from "./store";
import { normalizeZernioEvent, verifyZernioSignature, type ZEnvelope } from "./webhook";

export interface RouteDeps {
  store: WhatsappStore;
  enqueue: (job: IncomingJob) => Promise<void>;
  normalize: PhoneNormalizer;
  cacheGet?: (key: string) => Promise<string | null>;
  cachePut?: (key: string, value: string, ttlSec: number) => Promise<void>;
  log: (level: "info" | "warn" | "error", msg: string, extra?: Record<string, unknown>) => void;
}

const ACCOUNT_CACHE_TTL = 300; // secondes

const err = (code: string, message: string) => ({ error: { code, message } });

function defaultDeps(env: Bindings): RouteDeps {
  return {
    store: createSupabaseWhatsappStore(getSupabaseAdmin(env)),
    enqueue: async (job) => { await env.INCOMING_MESSAGES.send(job); },
    normalize: makeNormalizer(normalizePhone),
    cacheGet: env.CACHE ? (k) => env.CACHE.get(k) : undefined,
    cachePut: env.CACHE ? (k, v, ttl) => env.CACHE.put(k, v, { expirationTtl: Math.max(ttl, 60) }) : undefined,
    log: (level, msg, extra) => console[level](JSON.stringify({ scope: "whatsapp.webhook", msg, ...extra }))
  };
}

async function lookupAccount(deps: RouteDeps, zernioAccountId: string): Promise<Pick<AccountRow, "botId" | "businessId"> | null> {
  const key = `wa:acct:${zernioAccountId}`;
  if (deps.cacheGet) {
    const hit = await deps.cacheGet(key).catch(() => null);
    if (hit) { try { return JSON.parse(hit); } catch { /* cache corrompu : on relit en base */ } }
  }
  const row = await deps.store.findAccountByZernioId(zernioAccountId);
  if (!row) return null;
  const slim = { botId: row.botId, businessId: row.businessId };
  if (deps.cachePut) await deps.cachePut(key, JSON.stringify(slim), ACCOUNT_CACHE_TTL).catch(() => undefined);
  return slim;
}

export interface WebhookInput { rawBody: string; signature?: string | null; eventHeader?: string | null; eventIdHeader?: string | null; secret?: string }
export interface WebhookOutput { status: number; body: unknown }

/** Cœur du webhook, sans Hono : testable directement. `background` exécute les tâches non critiques sans retarder l'accusé. */
export async function processZernioWebhook(input: WebhookInput, deps: RouteDeps, background: (p: Promise<unknown>) => Promise<unknown>): Promise<WebhookOutput> {
  if (!input.secret) deps.log("error", "ZERNIO_WEBHOOK_SECRET manquant : tous les webhooks sont refusés");
  const valid = await verifyZernioSignature(input.rawBody, input.signature, input.secret);
  if (!valid) return { status: 401, body: err("invalid_signature", "Signature invalide.") };

  let envelope: ZEnvelope;
  try { envelope = JSON.parse(input.rawBody); } catch { return { status: 400, body: err("invalid_json", "Corps JSON invalide.") }; }
  const eventId = envelope.id ?? input.eventIdHeader ?? "";
  if (!eventId) return { status: 400, body: err("missing_event_id", "Identifiant d'événement manquant.") };
  envelope.id = eventId;
  envelope.event = envelope.event ?? input.eventHeader ?? undefined;

  // (2) Enregistrement AVANT l'accusé. Base indisponible → 503 : Zernio réessaie (jusqu'à 7 fois).
  let recorded;
  try {
    recorded = await deps.store.insertWebhookEvent("zernio", eventId, envelope);
  } catch (e) {
    deps.log("error", "webhook_events_insert_failed", { eventId, error: String((e as Error).message) });
    return { status: 503, body: err("storage_unavailable", "Service momentanément indisponible.") };
  }
  if (!recorded.inserted && recorded.processed) return { status: 200, body: { data: { received: true, duplicate: true } } };

  const ev = normalizeZernioEvent(envelope, deps.normalize);
  try {
    switch (ev.kind) {
      case "incoming": {
        const account = await lookupAccount(deps, ev.accountId);
        if (!account) {
          deps.log("warn", "unknown_account", { eventId, accountId: ev.accountId });
          await deps.store.markWebhookProcessed("zernio", eventId);
          return { status: 200, body: { data: { received: true, ignored: "unknown_account" } } };
        }
        // Le lien conversation est utile pour répondre, mais son échec ne doit pas empêcher d'enfiler le message.
        if (ev.zernioConversationId) {
          try { await deps.store.upsertConversationLink(account.botId, ev.job.from, ev.zernioConversationId); }
          catch (e) {
            deps.log("error", "conversation_link_failed", { eventId, error: String((e as Error).message) });
            await deps.store.recordWebhookError?.("zernio", eventId, `Lien conversation: ${String((e as Error).message)}`);
          }
        }
        await deps.enqueue({ ...ev.job, botId: account.botId, businessId: account.businessId });
        break; // `processed_at` sera posé par le consommateur une fois le message traité
      }
      case "status":
        await background(deps.store.updateDeliveryStatus(ev.providerMessageId, ev.status).then(() => deps.store.markWebhookProcessed("zernio", eventId)));
        break;
      case "business_echo": {
        const account = await lookupAccount(deps, ev.accountId);
        if (account && ev.zernioConversationId) await deps.store.markHandoverByLink(account.botId, ev.zernioConversationId);
        await deps.store.markWebhookProcessed("zernio", eventId);
        break;
      }
      case "account": {
        const row = ev.profileId ? await deps.store.findAccountByProfileId(ev.profileId) : null;
        if (row) {
          await deps.store.upsertAccount({
            botId: row.botId, businessId: row.businessId,
            zernioAccountId: ev.accountId ?? row.zernioAccountId ?? undefined,
            phoneNumber: ev.username ?? undefined,
            connectionStatus: ev.change === "connected" ? "connected" : "disconnected"
          });
        }
        await deps.store.markWebhookProcessed("zernio", eventId);
        break;
      }
      case "test":
      case "ignored":
        await deps.store.markWebhookProcessed("zernio", eventId);
        break;
    }
  } catch (e) {
    // Échec après enregistrement : 503 => Zernio réessaie ; le doublon non traité sera ré-enfilé.
    deps.log("error", "webhook_dispatch_failed", { eventId, kind: ev.kind, error: String((e as Error).message) });
    await deps.store.recordWebhookError?.("zernio", eventId, `Webhook (${ev.kind}): ${String((e as Error)?.message ?? e)}`);
    return { status: 503, body: err("dispatch_failed", "Traitement différé.") };
  }
  return { status: 200, body: { data: { received: true } } };
}

export function buildWhatsappRoutes(getDeps: (env: Bindings) => RouteDeps = defaultDeps) {
  const app = new Hono<{ Bindings: Bindings }>();
  app.post("/", async (c) => {
    const deps = getDeps(c.env);
    const background = (p: Promise<unknown>) => {
      const safe = p.catch((e) => deps.log("warn", "background_failed", { error: String((e as Error).message) }));
      try { c.executionCtx.waitUntil(safe); } catch { /* pas de executionCtx (tests) */ }
      return safe;
    };
    const out = await processZernioWebhook({
      rawBody: await c.req.text(),
      signature: c.req.header("X-Zernio-Signature") ?? c.req.header("X-Late-Signature"),
      eventHeader: c.req.header("X-Zernio-Event"),
      eventIdHeader: c.req.header("X-Zernio-Event-Id") ?? c.req.header("X-Late-Event-Id"),
      secret: c.env.ZERNIO_WEBHOOK_SECRET?.trim() // un espace / retour à la ligne collé avec le secret ne doit pas casser la signature
    }, deps, background);
    return c.json(out.body, out.status as ContentfulStatusCode);
  });
  return app;
}

export const whatsappRoutes = buildWhatsappRoutes();
