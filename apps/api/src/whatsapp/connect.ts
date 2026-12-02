/**
 * Connexion d'un numéro WhatsApp via Zernio (Embedded Signup / coexistence) et suivi du statut.
 * Utilisé par IA-4 (assistant de connexion du tableau de bord) et IA-5.
 *
 * Flux (doc : https://docs.zernio.com/platforms/whatsapp/connection) :
 *  1. Un « profil » Zernio par commerçant (externalId = business_id).
 *  2. GET /v1/connect/whatsapp?profileId=&redirect_url=&onboarding=&signup=hosted  →  { authUrl, state }.
 *     On envoie le navigateur du commerçant sur `authUrl` (page hébergée par Zernio, pas la boîte de dialogue Meta).
 *  3. `onboarding` : « business_app » ou absent = coexistence (le commerçant garde son appli WhatsApp Business),
 *     « api » = Cloud API seulement.
 *  4. Au retour, le compte WhatsApp apparaît dans GET /v1/accounts ; Zernio envoie aussi un webhook
 *     account.connected (traité dans routes.ts).
 */
import type { Bindings } from "../env";
import { getSupabaseAdmin } from "../auth";
import { createZernioClient, ZernioError, type ZernioClient } from "./zernio-client";
import { createSupabaseWhatsappStore, type WhatsappStore } from "./store";

export type ConnectionState = "not_started" | "pending" | "connected" | "disconnected" | "error";

export interface ConnectionStatus {
  status: ConnectionState;
  phoneNumber?: string;
  coexistence?: boolean;
  zernioAccountId?: string;
}

/** `alreadyConnected` : un numéro WhatsApp déjà connecté chez Zernio a été reconnu et relié tout seul (pas d'adresse à ouvrir). */
export interface StartConnectionResult { authUrl: string; state?: string; profileId: string; alreadyConnected?: boolean; phoneNumber?: string }

export interface ConnectDeps {
  client: ZernioClient;
  store: WhatsappStore;
  publicDashboardUrl: string;
}

export interface StartConnectionOptions {
  /** Défaut : `${PUBLIC_DASHBOARD_URL}/parametres?connected=1` (page Paramètres du tableau de bord). */
  redirectUrl?: string;
  /** Coexistence (défaut) ou Cloud API seule. */
  onboarding?: "business_app" | "api";
}

function defaultDeps(env: Bindings): ConnectDeps {
  return {
    client: createZernioClient(env),
    store: createSupabaseWhatsappStore(getSupabaseAdmin(env)),
    publicDashboardUrl: env.PUBLIC_DASHBOARD_URL
  };
}

/** Extrait un identifiant depuis les formes de réponse plausibles. À VÉRIFIER (doc) : forme exacte de POST /v1/profiles. */
function pickId(res: any): string | undefined {
  return res?.profile?._id ?? res?.profile?.id ?? res?.data?._id ?? res?.data?.id ?? res?._id ?? res?.id;
}

async function ensureProfile(deps: ConnectDeps, botId: string, businessId: string, existing: string | null): Promise<string> {
  if (existing) return existing;
  const name = (await deps.store.getBusinessName(businessId)) ?? `Commerce ${businessId.slice(0, 8)}`;
  // À VÉRIFIER (doc) : champs exacts de « Create profile » (https://docs.zernio.com/profiles/create-profile).
  // La doc multi-tenant indique que `externalId` sert à retrouver le client dans les webhooks.
  const res = await deps.client.request("/v1/profiles", { method: "POST", body: { name, externalId: businessId }, retries: 1 });
  const id = pickId(res);
  if (!id) throw new ZernioError("Réponse Zernio inattendue à la création du profil", "server", 502, "profile_id_missing", res);
  return id;
}


/**
 * Reconnaît un numéro WhatsApp DÉJÀ connecté dans le compte Zernio du commerçant (créé à la main, ou sous un autre profil)
 * et le relie à ce commerce, sans repasser par la connexion Meta. Prudence multi-commerces : on n'adopte que
 *  - un compte déjà relié à CE bot, ou
 *  - l'unique compte WhatsApp actif non relié à un autre commerce (s'il y en a plusieurs, on ne devine pas).
 */
async function adoptExistingAccount(deps: ConnectDeps, botId: string, businessId: string): Promise<(ConnectionStatus & { profileId?: string }) | null> {
  try {
    const res: any = await deps.client.request("/v1/accounts", { retries: 1 });
    const list: any[] = res?.accounts ?? res?.data ?? [];
    const active = list.filter((a) => (a.platform ?? "").toLowerCase() === "whatsapp" && a.isActive !== false && a.status !== "disconnected");
    const candidates: { a: any; id: string; owner: Awaited<ReturnType<WhatsappStore["findAccountByZernioId"]>> }[] = [];
    for (const a of active) {
      const id = String(a._id ?? a.id ?? a.accountId ?? "");
      if (id) candidates.push({ a, id, owner: await deps.store.findAccountByZernioId(id) });
    }
    const mine = candidates.filter((x) => x.owner?.botId === botId);
    const free = candidates.filter((x) => !x.owner);
    const pick = mine[0] ?? (free.length === 1 ? free[0] : undefined);
    if (!pick) return null;
    const phone = pick.a.username ?? pick.a.phoneNumber ?? pick.a.displayPhoneNumber ?? pick.owner?.phoneNumber ?? undefined;
    const profileId = String(pick.a.profileId ?? pick.a.profile?._id ?? pick.a.profile?.id ?? pick.owner?.zernioProfileId ?? "") || undefined;
    await deps.store.upsertAccount({
      botId, businessId, zernioAccountId: pick.id, zernioProfileId: profileId,
      phoneNumber: phone ? String(phone) : undefined, connectionStatus: "connected", coexistence: pick.owner?.coexistence ?? false
    });
    return { status: "connected", phoneNumber: phone ? String(phone) : undefined, zernioAccountId: pick.id, profileId };
  } catch {
    return null; // Zernio injoignable : on retombe sur le parcours normal
  }
}

export async function startConnection(env: Bindings, botId: string, opts: StartConnectionOptions = {}, deps: ConnectDeps = defaultDeps(env)): Promise<StartConnectionResult> {
  const account = await deps.store.findAccountByBotId(botId);
  // Le business_id vient du bot : l'appelant (IA-4) a déjà vérifié que ce bot appartient au commerçant du JWT.
  const businessId = account?.businessId ?? (await resolveBusinessId(env, botId));
  // Numéro déjà connecté chez Zernio ? On le relie directement (sauf si l'utilisateur demande explicitement de reconnecter).
  if (account?.connectionStatus !== "connected") {
    const adopted = await adoptExistingAccount(deps, botId, businessId);
    if (adopted) return { authUrl: "", profileId: adopted.profileId ?? "", alreadyConnected: true, phoneNumber: adopted.phoneNumber };
  }
  const profileId = await ensureProfile(deps, botId, businessId, account?.zernioProfileId ?? null);

  const redirect = opts.redirectUrl ?? `${deps.publicDashboardUrl.replace(/\/$/, "")}/parametres?connected=1`;
  const onboarding = opts.onboarding ?? "business_app";
  const res = await deps.client.request<{ authUrl?: string; state?: string }>("/v1/connect/whatsapp", {
    query: { profileId, redirect_url: redirect, onboarding, signup: "hosted" }
  });
  if (!res?.authUrl) throw new ZernioError("Zernio n'a pas renvoyé d'adresse de connexion", "server", 502, "auth_url_missing", res);

  await deps.store.upsertAccount({ botId, businessId, zernioProfileId: profileId, connectionStatus: "pending", coexistence: onboarding !== "api" });
  await deps.store.setBotStatus(botId, "pending_connection");
  return { authUrl: res.authUrl, state: res.state, profileId };
}

async function resolveBusinessId(env: Bindings, botId: string): Promise<string> {
  const db = getSupabaseAdmin(env);
  const { data, error } = await db.from("bots").select("business_id").eq("id", botId).maybeSingle();
  if (error || !data?.business_id) throw new Error("Bot introuvable");
  return data.business_id as string;
}

/**
 * Statut de connexion. Si la base dit « pending », on interroge Zernio (GET /v1/accounts?profileId=)
 * pour détecter la fin du parcours même si le webhook account.connected n'est pas encore arrivé.
 * À VÉRIFIER (doc) : forme exacte de la réponse de GET /v1/accounts (liste sous `accounts`).
 */
export async function getConnectionStatus(env: Bindings, botId: string, deps: ConnectDeps = defaultDeps(env)): Promise<ConnectionStatus> {
  const row = await deps.store.findAccountByBotId(botId);
  if (!row || !row.zernioProfileId) {
    // Rien d'enregistré : un numéro déjà connecté chez Zernio est relié automatiquement.
    const businessId = row?.businessId ?? (await resolveBusinessId(env, botId).catch(() => null));
    const adopted = businessId ? await adoptExistingAccount(deps, botId, businessId) : null;
    return adopted ? { status: "connected", phoneNumber: adopted.phoneNumber, zernioAccountId: adopted.zernioAccountId } : { status: "not_started" };
  }

  const known = row.connectionStatus;
  if (known === "connected" && row.zernioAccountId) {
    return { status: "connected", phoneNumber: row.phoneNumber ?? undefined, coexistence: row.coexistence, zernioAccountId: row.zernioAccountId };
  }

  try {
    const res: any = await deps.client.request("/v1/accounts", { query: { profileId: row.zernioProfileId }, retries: 1 });
    const list: any[] = res?.accounts ?? res?.data ?? [];
    const wa = list.find((a) => (a.platform ?? "").toLowerCase() === "whatsapp");
    if (wa) {
      const accountId = String(wa._id ?? wa.id ?? wa.accountId);
      const phone = wa.username ?? wa.phoneNumber ?? wa.displayPhoneNumber ?? row.phoneNumber ?? undefined;
      const isConnected = wa.isActive !== false && wa.status !== "disconnected";
      await deps.store.upsertAccount({
        botId, businessId: row.businessId, zernioAccountId: accountId,
        phoneNumber: phone ? String(phone) : undefined,
        connectionStatus: isConnected ? "connected" : "disconnected"
      });
      return { status: isConnected ? "connected" : "disconnected", phoneNumber: phone ? String(phone) : undefined, coexistence: row.coexistence, zernioAccountId: accountId };
    }
  } catch (e) {
    if (e instanceof ZernioError && (e.kind === "auth" || e.kind === "inbox_required")) return { status: "error" };
    // Zernio injoignable : on renvoie l'état connu plutôt que de casser l'écran.
  }
  if (known !== "disconnected") {
    const adopted = await adoptExistingAccount(deps, botId, row.businessId);
    if (adopted) return { status: "connected", phoneNumber: adopted.phoneNumber, zernioAccountId: adopted.zernioAccountId, coexistence: row.coexistence };
  }
  return { status: known === "disconnected" ? "disconnected" : "pending", phoneNumber: row.phoneNumber ?? undefined, coexistence: row.coexistence };
}

/**
 * Aide d'installation (à lancer une fois par environnement, pas à chaque requête) : crée l'endpoint webhook Zernio.
 * Le secret est celui de `ZERNIO_WEBHOOK_SECRET` : Zernio signe avec lui et n'en génère jamais pour nous.
 */
export const ZERNIO_WEBHOOK_EVENTS = [
  "message.received", "message.sent", "message.delivered", "message.read", "message.failed",
  "account.connected", "account.disconnected"
] as const;

export async function registerWebhook(env: Bindings, publicApiUrl: string, deps: Pick<ConnectDeps, "client"> = { client: createZernioClient(env) }): Promise<unknown> {
  return deps.client.request("/v1/webhooks/settings", {
    method: "POST",
    body: {
      name: `Assistant ${env.APP_ENV}`,
      url: `${publicApiUrl.replace(/\/$/, "")}/webhooks/zernio`,
      secret: env.ZERNIO_WEBHOOK_SECRET,
      events: [...ZERNIO_WEBHOOK_EVENTS]
    }
  });
}

export type EnsureWebhookResult = { action: "created" | "updated"; url: string; wasActive?: boolean };

/**
 * S'assure que Zernio envoie bien les messages à CE Worker : crée le webhook s'il manque, ou le met à jour
 * (réactivation, secret, événements) s'il existe. Idempotent. Un webhook est désactivé AUTOMATIQUEMENT par Zernio après
 * 10 échecs consécutifs : c'est la cause classique d'un assistant qui ne reçoit plus rien (aucun message dans `webhook_events`).
 */
export async function ensureWebhook(env: Bindings, publicApiUrl: string, deps: Pick<ConnectDeps, "client"> = { client: createZernioClient(env) }): Promise<EnsureWebhookResult> {
  if (!env.ZERNIO_WEBHOOK_SECRET) throw new Error("ZERNIO_WEBHOOK_SECRET manquant dans les secrets du Worker");
  const url = `${publicApiUrl.replace(/\/$/, "")}/webhooks/zernio`;
  const events = [...ZERNIO_WEBHOOK_EVENTS];
  const list: any = await deps.client.request("/v1/webhooks/settings", { retries: 1 });
  const hooks: any[] = list?.webhooks ?? list?.data ?? (Array.isArray(list) ? list : []);
  const mine = hooks.find((h) => String(h?.url ?? "").replace(/\/$/, "") === url);
  if (!mine) {
    await deps.client.request("/v1/webhooks/settings", { method: "POST", body: { name: `Assistant ${env.APP_ENV}`.slice(0, 50), url, secret: env.ZERNIO_WEBHOOK_SECRET, events, isActive: true } });
    return { action: "created", url };
  }
  const id = mine._id ?? mine.id;
  if (!id) throw new ZernioError("Webhook Zernio sans identifiant", "server", 502, "webhook_id_missing", mine);
  await deps.client.request("/v1/webhooks/settings", { method: "PUT", body: { _id: id, url, secret: env.ZERNIO_WEBHOOK_SECRET, events, isActive: true } });
  return { action: "updated", url, wasActive: mine.isActive !== false };
}
