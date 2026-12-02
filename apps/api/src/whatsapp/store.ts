/**
 * Accès base de données propre à la zone WhatsApp (webhook, routage d'envoi, connexion).
 * Interface + implémentation Supabase (clé service role, serveur uniquement).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export interface AccountRow {
  botId: string;
  businessId: string;
  zernioAccountId: string | null;
  zernioProfileId: string | null;
  phoneNumber: string | null;
  connectionStatus: string | null;
  coexistence: boolean;
}

export interface WebhookInsertResult { inserted: boolean; processed: boolean }

export interface WhatsappStore {
  findAccountByZernioId(zernioAccountId: string): Promise<AccountRow | null>;
  findAccountByBotId(botId: string): Promise<AccountRow | null>;
  findAccountByProfileId(zernioProfileId: string): Promise<AccountRow | null>;
  /** Enregistre l'événement (unique provider+event_id). `inserted=false` = doublon. */
  insertWebhookEvent(provider: string, eventId: string, payload: unknown): Promise<WebhookInsertResult>;
  markWebhookProcessed(provider: string, eventId: string): Promise<void>;
  /** Garde la raison d'un échec dans `payload._processing` (affichée par le diagnostic). Ne doit jamais lever. */
  recordWebhookError?(provider: string, eventId: string, detail: string): Promise<void>;
  /** Mémorise la conversation Zernio d'un client (nécessaire pour répondre via l'API inbox). */
  upsertConversationLink(botId: string, phone: string, zernioConversationId: string): Promise<void>;
  getConversationLink(botId: string, phone: string): Promise<string | null>;
  updateDeliveryStatus(providerMessageId: string, status: string): Promise<void>;
  markHandoverByLink(botId: string, zernioConversationId: string): Promise<void>;
  upsertAccount(row: { botId: string; businessId: string; zernioProfileId?: string; zernioAccountId?: string; phoneNumber?: string; connectionStatus?: string; coexistence?: boolean }): Promise<void>;
  setBotStatus(botId: string, status: string): Promise<void>;
  getBusinessName(businessId: string): Promise<string | null>;
}

const mapAccount = (r: any): AccountRow => ({
  botId: r.bot_id,
  businessId: r.business_id,
  zernioAccountId: r.zernio_account_id ?? null,
  zernioProfileId: r.zernio_profile_id ?? null,
  phoneNumber: r.phone_number ?? null,
  connectionStatus: r.connection_status ?? null,
  coexistence: !!r.coexistence
});

export function createSupabaseWhatsappStore(db: SupabaseClient): WhatsappStore {
  const one = async (q: any) => {
    const { data, error } = await q.limit(1).maybeSingle();
    if (error) throw new Error(`Supabase: ${error.message}`);
    return data;
  };
  return {
    async findAccountByZernioId(id) {
      const r = await one(db.from("whatsapp_accounts").select("*").eq("zernio_account_id", id));
      return r ? mapAccount(r) : null;
    },
    async findAccountByBotId(botId) {
      const r = await one(db.from("whatsapp_accounts").select("*").eq("bot_id", botId));
      return r ? mapAccount(r) : null;
    },
    async findAccountByProfileId(profileId) {
      const r = await one(db.from("whatsapp_accounts").select("*").eq("zernio_profile_id", profileId));
      return r ? mapAccount(r) : null;
    },
    async insertWebhookEvent(provider, eventId, payload) {
      // ignoreDuplicates => ON CONFLICT DO NOTHING ; select() renvoie [] en cas de doublon.
      // ATTENTION : la contrainte unique de la table porte sur `event_id` SEUL (pas sur provider+event_id) : onConflict doit la nommer exactement.
      const { data, error } = await db
        .from("webhook_events")
        .upsert({ provider, event_id: eventId, payload }, { onConflict: "event_id", ignoreDuplicates: true })
        .select("id");
      if (error) throw new Error(`Supabase: ${error.message}`);
      if (data && data.length > 0) return { inserted: true, processed: false };
      const row = await one(db.from("webhook_events").select("processed_at").eq("provider", provider).eq("event_id", eventId));
      return { inserted: false, processed: !!row?.processed_at };
    },
    async markWebhookProcessed(provider, eventId) {
      const { error } = await db.from("webhook_events").update({ processed_at: new Date().toISOString() }).eq("provider", provider).eq("event_id", eventId);
      if (error) throw new Error(`Supabase: ${error.message}`);
    },
    async recordWebhookError(provider, eventId, detail) {
      try {
        const { data } = await db.from("webhook_events").select("payload").eq("provider", provider).eq("event_id", eventId).maybeSingle();
        if (!data) return;
        const payload = { ...((data.payload as Record<string, unknown>) ?? {}), _processing: { status: "error", detail: detail.slice(0, 400), at: new Date().toISOString() } };
        await db.from("webhook_events").update({ payload }).eq("provider", provider).eq("event_id", eventId);
      } catch { /* best effort */ }
    },
    async upsertConversationLink(botId, phone, zid) {
      const { error } = await db
        .from("whatsapp_conversation_links")
        .upsert({ bot_id: botId, phone, zernio_conversation_id: zid, updated_at: new Date().toISOString() }, { onConflict: "bot_id,phone" });
      if (error) throw new Error(`Supabase: ${error.message}`);
    },
    async getConversationLink(botId, phone) {
      const r = await one(db.from("whatsapp_conversation_links").select("zernio_conversation_id").eq("bot_id", botId).eq("phone", phone));
      return r?.zernio_conversation_id ?? null;
    },
    async updateDeliveryStatus(providerMessageId, status) {
      const { error } = await db.from("messages").update({ delivery_status: status }).eq("provider_message_id", providerMessageId);
      if (error) throw new Error(`Supabase: ${error.message}`);
    },
    async markHandoverByLink(botId, zid) {
      const { data: link } = await db.from("whatsapp_conversation_links").select("phone").eq("bot_id", botId).eq("zernio_conversation_id", zid).maybeSingle();
      if (!link?.phone) return;
      const { data: contact } = await db.from("contacts").select("id").eq("whatsapp_id", link.phone).limit(1).maybeSingle();
      if (!contact?.id) return;
      await db
        .from("conversations")
        .update({ status: "human_handover", human_handover_at: new Date().toISOString() })
        .eq("bot_id", botId).eq("contact_id", contact.id).eq("status", "open");
    },
    async upsertAccount(row) {
      const payload: Record<string, unknown> = { bot_id: row.botId, business_id: row.businessId };
      if (row.zernioProfileId !== undefined) payload.zernio_profile_id = row.zernioProfileId;
      if (row.zernioAccountId !== undefined) payload.zernio_account_id = row.zernioAccountId;
      if (row.phoneNumber !== undefined) payload.phone_number = row.phoneNumber;
      if (row.connectionStatus !== undefined) payload.connection_status = row.connectionStatus;
      if (row.coexistence !== undefined) payload.coexistence = row.coexistence;
      const { error } = await db.from("whatsapp_accounts").upsert(payload, { onConflict: "bot_id" });
      if (error) throw new Error(`Supabase: ${error.message}`);
    },
    async setBotStatus(botId, status) {
      const { error } = await db.from("bots").update({ status }).eq("id", botId);
      if (error) throw new Error(`Supabase: ${error.message}`);
    },
    async getBusinessName(businessId) {
      const r = await one(db.from("businesses").select("business_name").eq("id", businessId));
      return r?.business_name ?? null;
    }
  };
}
