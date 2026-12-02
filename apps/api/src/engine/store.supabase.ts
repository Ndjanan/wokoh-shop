/**
 * Implémentation Supabase de `EngineStore` (clé service role : serveur uniquement).
 * Noms de tables et de colonnes = modèle de données commun (contrat). Le `business_id` est toujours renseigné
 * ou filtré explicitement, car la clé service role contourne la RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { emptyState, SlotTakenError } from "./types";
import type { AppointmentRow, CatalogItem, ConversationRow, EngineStore, OrderItemRow, OrderRow, ServiceRow, StoredMessage } from "./types";

/** Bucket Storage des photos du catalogue. À VÉRIFIER avec IA-1/IA-4 (nom réel du bucket). */
export const CATALOG_BUCKET = "catalog-images";

const DEFAULT_LEVELS = { faq: true, catalog: true, ai: true };

function ok(r: { data: any; error: { message: string; code?: string } | null }): any {
  if (r.error) throw Object.assign(new Error(`Supabase: ${r.error.message}`), { code: r.error.code });
  return r.data;
}

// Deux clés étrangères existent (simple + composite, migration 0008) : on nomme la composite pour lever l'ambiguïté PostgREST.
const IMAGE_COLS = "catalog_item_images!catalog_item_images_item_cfk(storage_path, enhanced_storage_path, position)";

/** Une variante mal formée (ajout manuel en SQL) ne doit jamais faire planter le bot : on garde seulement { name, options[] } valides. */
function cleanVariants(v: unknown): { name: string; options: string[] }[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x) => x && typeof x === "object" && typeof (x as any).name === "string" && Array.isArray((x as any).options))
    .map((x: any) => ({ name: x.name, options: x.options.filter((o: unknown) => typeof o === "string") }));
}

function mapItem(r: any): CatalogItem {
  const imgs: any[] = [...(r.catalog_item_images ?? [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const first = imgs[0];
  return {
    id: r.id, businessId: r.business_id, kind: r.kind ?? "product", name: r.name, description: r.description, aiDescription: r.ai_description,
    priceXaf: Number(r.price_xaf ?? 0), variants: cleanVariants(r.variants),
    stockQuantity: r.stock_quantity ?? null, isAvailable: r.is_available !== false, category: r.category,
    imagePath: first ? first.enhanced_storage_path ?? first.storage_path ?? null : null
  };
}

const mapConv = (r: any): ConversationRow => ({
  id: r.id, botId: r.bot_id, businessId: r.business_id, contactId: r.contact_id, status: r.status,
  humanHandoverAt: r.human_handover_at, lastInboundAt: r.last_inbound_at, entryPointExpiresAt: r.entry_point_expires_at,
  lastMessageAt: r.last_message_at, state: r.state && typeof r.state === "object" && r.state.v === 1 ? r.state : emptyState()
});

const mapContact = (r: any) => ({
  id: r.id, businessId: r.business_id, whatsappId: r.whatsapp_id, displayName: r.display_name,
  marketingConsentAt: r.marketing_consent_at, optedOutAt: r.opted_out_at
});

const mapAppt = (r: any): AppointmentRow => ({
  id: r.id, businessId: r.business_id, contactId: r.contact_id, serviceId: r.service_id,
  startsAt: r.starts_at, endsAt: r.ends_at, status: r.status, reminderSentAt: r.reminder_sent_at
});

const mapOrder = (r: any): OrderRow => ({
  id: r.id, businessId: r.business_id, contactId: r.contact_id, conversationId: r.conversation_id, orderNumber: r.order_number,
  status: r.status, deliveryMode: r.delivery_mode, deliveryAddress: r.delivery_address, customerName: r.customer_name,
  customerPhone: r.customer_phone, totalXaf: Number(r.total_xaf), paidAt: r.paid_at
});

export function createSupabaseEngineStore(db: SupabaseClient): EngineStore {
  return {
    async getBotContext(botId) {
      const bot = ok(await db.from("bots").select("*").eq("id", botId).maybeSingle());
      if (!bot) return null;
      const m = ok(await db.from("businesses").select("*").eq("id", bot.business_id).maybeSingle());
      if (!m) return null;
      const acc = ok(await db.from("whatsapp_accounts").select("phone_number").eq("bot_id", botId).limit(1).maybeSingle());
      return {
        bot: { id: bot.id, businessId: bot.business_id, name: bot.name, welcomeMessage: bot.welcome_message, isEnabled: !!bot.is_enabled, status: bot.status },
        business: {
          id: m.id, businessName: m.business_name, businessType: m.business_type, phone: m.phone, city: m.city, address: m.address,
          tone: (["formel", "amical", "decontracte"].includes(m.tone) ? m.tone : "amical"), momoNumber: m.momo_number,
          paymentLink: m.payment_link, paymentInstructions: m.payment_instructions, levels: { ...DEFAULT_LEVELS, ...(m.levels_enabled ?? {}) }
        },
        botPhone: acc?.phone_number ?? null
      };
    },

    async upsertContact(businessId, whatsappId, displayName) {
      const existing = ok(await db.from("contacts").select("*").eq("business_id", businessId).eq("whatsapp_id", whatsappId).limit(1).maybeSingle());
      if (existing) return mapContact(existing);
      const row = ok(await db.from("contacts").upsert({ business_id: businessId, whatsapp_id: whatsappId, display_name: displayName ?? null }, { onConflict: "business_id,whatsapp_id" }).select("*").single());
      return mapContact(row);
    },
    async getContact(id) { const r = ok(await db.from("contacts").select("*").eq("id", id).maybeSingle()); return r ? mapContact(r) : null; },
    async updateContact(id, p) {
      const patch: Record<string, unknown> = {};
      if (p.optedOutAt !== undefined) patch.opted_out_at = p.optedOutAt;
      if (p.marketingConsentAt !== undefined) patch.marketing_consent_at = p.marketingConsentAt;
      if (p.displayName !== undefined) patch.display_name = p.displayName;
      ok(await db.from("contacts").update(patch).eq("id", id));
    },

    async getOrCreateConversation(botId, businessId, contactId) {
      const r = ok(await db.from("conversations").select("*").eq("bot_id", botId).eq("contact_id", contactId).in("status", ["open", "human_handover"]).order("created_at", { ascending: false }).limit(1).maybeSingle());
      if (r) return mapConv(r);
      const created = ok(await db.from("conversations").insert({ bot_id: botId, business_id: businessId, contact_id: contactId, status: "open", state: emptyState() }).select("*").single());
      return mapConv(created);
    },
    async getConversation(id) { const r = ok(await db.from("conversations").select("*").eq("id", id).maybeSingle()); return r ? mapConv(r) : null; },
    async getLatestConversationForContact(contactId) {
      const r = ok(await db.from("conversations").select("*").eq("contact_id", contactId).order("last_inbound_at", { ascending: false, nullsFirst: false }).limit(1).maybeSingle());
      return r ? mapConv(r) : null;
    },
    async updateConversation(id, p) {
      const patch: Record<string, unknown> = {};
      if (p.status !== undefined) patch.status = p.status;
      if (p.humanHandoverAt !== undefined) patch.human_handover_at = p.humanHandoverAt;
      if (p.lastInboundAt !== undefined) patch.last_inbound_at = p.lastInboundAt;
      if (p.entryPointExpiresAt !== undefined) patch.entry_point_expires_at = p.entryPointExpiresAt;
      if (p.lastMessageAt !== undefined) patch.last_message_at = p.lastMessageAt;
      if (p.state !== undefined) patch.state = p.state;
      ok(await db.from("conversations").update(patch).eq("id", id));
    },

    async insertMessage(m: StoredMessage) {
      const rows = ok(await db.from("messages").upsert({
        conversation_id: m.conversationId, business_id: m.businessId, provider_message_id: m.providerMessageId, direction: m.direction, sender: m.sender,
        content_type: m.contentType, body: m.body ?? null, media_path: m.mediaPath ?? null, transcription: m.transcription ?? null,
        template_name: m.templateName ?? null, delivery_status: m.deliveryStatus ?? null
      }, { onConflict: "provider_message_id", ignoreDuplicates: true }).select("id"));
      return { inserted: (rows?.length ?? 0) > 0 };
    },
    async recentMessages(conversationId, limit) {
      const rows = ok(await db.from("messages").select("*").eq("conversation_id", conversationId).order("created_at", { ascending: false }).limit(limit)) ?? [];
      return rows.reverse().map((r: any): StoredMessage => ({
        conversationId: r.conversation_id, businessId: r.business_id, providerMessageId: r.provider_message_id, direction: r.direction, sender: r.sender,
        contentType: r.content_type, body: r.body, mediaPath: r.media_path, transcription: r.transcription, templateName: r.template_name,
        deliveryStatus: r.delivery_status, createdAt: r.created_at
      }));
    },
    async setTranscription(providerMessageId, transcription) { ok(await db.from("messages").update({ transcription }).eq("provider_message_id", providerMessageId)); },

    async listFaqs(businessId) {
      const rows = ok(await db.from("faqs").select("*").eq("business_id", businessId).eq("is_active", true)) ?? [];
      return rows.map((r: any) => ({ id: r.id, question: r.question, answer: r.answer, keywords: r.keywords ?? [], isActive: r.is_active !== false }));
    },
    async listCatalog(businessId) {
      const rows = ok(await db.from("catalog_items").select(`*, ${IMAGE_COLS}`).eq("business_id", businessId).is("deleted_at", null).order("created_at", { ascending: true }).limit(500)) ?? [];
      return rows.map(mapItem);
    },
    async getCatalogItems(ids) {
      if (!ids.length) return [];
      const rows = ok(await db.from("catalog_items").select(`*, ${IMAGE_COLS}`).in("id", ids).is("deleted_at", null)) ?? [];
      return rows.map(mapItem);
    },
    async listServices(businessId) {
      const rows = ok(await db.from("services").select(`id, catalog_item_id, duration_minutes, buffer_minutes, is_active, catalog_items!services_item_cfk!inner(*, ${IMAGE_COLS})`).eq("catalog_items.business_id", businessId).eq("is_active", true)) ?? [];
      return rows.map((r: any): ServiceRow => ({
        id: r.id, catalogItemId: r.catalog_item_id, durationMinutes: r.duration_minutes, bufferMinutes: r.buffer_minutes ?? 0, isActive: !!r.is_active,
        item: mapItem({ ...r.catalog_items, kind: "service" })
      }));
    },
    async listOpeningHours(businessId) {
      const rows = ok(await db.from("opening_hours").select("*").eq("business_id", businessId)) ?? [];
      return rows.map((r: any) => ({ weekday: r.weekday, opensAt: r.opens_at, closesAt: r.closes_at, isClosed: !!r.is_closed }));
    },

    async listAppointmentsBetween(businessId, from, to) {
      const rows = ok(await db.from("appointments").select("*").eq("business_id", businessId).eq("status", "confirmed").lt("starts_at", to).gt("ends_at", from)) ?? [];
      return rows.map(mapAppt);
    },
    async listUpcomingAppointments(contactId, nowIso) {
      const rows = ok(await db.from("appointments").select("*").eq("contact_id", contactId).eq("status", "confirmed").gt("starts_at", nowIso).order("starts_at", { ascending: true })) ?? [];
      return rows.map(mapAppt);
    },
    async getAppointment(id) { const r = ok(await db.from("appointments").select("*").eq("id", id).maybeSingle()); return r ? mapAppt(r) : null; },
    async createAppointment(a) {
      const { data, error } = await db.from("appointments").insert({
        business_id: a.businessId, contact_id: a.contactId, service_id: a.serviceId, starts_at: a.startsAt, ends_at: a.endsAt, status: a.status
      }).select("*").single();
      if (error) { if (error.code === "23P01") throw new SlotTakenError("slot_taken"); throw new Error(`Supabase: ${error.message}`); }
      return mapAppt(data);
    },
    async updateAppointment(id, p) {
      const patch: Record<string, unknown> = {};
      if (p.status !== undefined) patch.status = p.status;
      if (p.reminderSentAt !== undefined) patch.reminder_sent_at = p.reminderSentAt;
      ok(await db.from("appointments").update(patch).eq("id", id));
    },
    async findDueAppointments(from, to) {
      const rows = ok(await db.from("appointments").select("*").eq("status", "confirmed").is("reminder_sent_at", null).gte("starts_at", from).lte("starts_at", to).limit(500)) ?? [];
      return rows.map(mapAppt);
    },

    async findFollowUpCandidates(nowIso, from, to) {
      const rows = ok(await db.from("conversations").select("*").eq("status", "open").gt("entry_point_expires_at", nowIso).gte("last_inbound_at", from).lte("last_inbound_at", to).limit(300)) ?? [];
      return rows.map(mapConv);
    },

    async createOrder(order, items: OrderItemRow[], orderNumber) {
      const { data, error } = await db.from("orders").insert({
        business_id: order.businessId, contact_id: order.contactId, conversation_id: order.conversationId, order_number: orderNumber, status: order.status,
        delivery_mode: order.deliveryMode, delivery_address: order.deliveryAddress ?? null, customer_name: order.customerName ?? null,
        customer_phone: order.customerPhone ?? null, total_xaf: order.totalXaf
      }).select("*").single();
      if (error) { if (error.code === "23505") return { conflict: true as const }; throw new Error(`Supabase: ${error.message}`); }
      const { error: e2 } = await db.from("order_items").insert(items.map((i) => ({
        order_id: data.id, catalog_item_id: i.catalogItemId, item_name: i.itemName, variant: i.variant, quantity: i.quantity, unit_price_xaf: i.unitPriceXaf
      })));
      if (e2) { await db.from("orders").delete().eq("id", data.id); throw new Error(`Supabase: ${e2.message}`); }
      return mapOrder(data);
    },
    async getOrder(orderId) {
      const o = ok(await db.from("orders").select("*").eq("id", orderId).maybeSingle());
      if (!o) return null;
      const items = ok(await db.from("order_items").select("*").eq("order_id", orderId)) ?? [];
      return { order: mapOrder(o), items: items.map((i: any): OrderItemRow => ({ orderId, catalogItemId: i.catalog_item_id, itemName: i.item_name, variant: i.variant ?? {}, quantity: i.quantity, unitPriceXaf: Number(i.unit_price_xaf) })) };
    },
    async updateOrder(id, p) {
      const patch: Record<string, unknown> = {};
      if (p.status !== undefined) patch.status = p.status;
      if (p.paidAt !== undefined) patch.paid_at = p.paidAt;
      ok(await db.from("orders").update(patch).eq("id", id));
    },

    async insertNotification(n) {
      ok(await db.from("business_notifications").insert({ business_id: n.businessId, kind: n.kind, title: n.title, body: n.body, conversation_id: n.conversationId ?? null, order_id: n.orderId ?? null }));
    },
    async insertAiLog(l) {
      ok(await db.from("ai_logs").insert({
        business_id: l.businessId, conversation_id: l.conversationId, provider: "engine", model: "hesitation", task: l.task, latency_ms: 0,
        success: l.success, error: l.error ?? null, hesitated: l.hesitated, confidence: l.confidence ?? null, question: l.question ?? null
      }));
    },
    async signedImageUrl(path) {
      const { data, error } = await db.storage.from(CATALOG_BUCKET).createSignedUrl(path, 3600);
      return error ? null : data?.signedUrl ?? null;
    },
    async recordProcessing(eventId, info) {
      const cur = ok(await db.from("webhook_events").select("payload").eq("provider", "zernio").eq("event_id", eventId).maybeSingle());
      if (!cur) return;
      const payload = { ...(cur.payload ?? {}), _processing: { ...info, detail: info.detail?.slice(0, 400), at: new Date().toISOString() } };
      ok(await db.from("webhook_events").update({ payload }).eq("provider", "zernio").eq("event_id", eventId));
    },
    async markWebhookProcessed(eventId) {
      ok(await db.from("webhook_events").update({ processed_at: new Date().toISOString() }).eq("provider", "zernio").eq("event_id", eventId));
    }
  };
}
