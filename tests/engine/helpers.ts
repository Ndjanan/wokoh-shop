/** Faux services en mémoire pour tester le moteur sans réseau ni base. */
import { AiUnavailableError, type AiService, type BotAccess, type IncomingJob, type Messenger, type UsageKind } from "../../packages/shared/src/contracts";
import type { EngineDeps } from "../../apps/api/src/engine/deps";
import { handleIncomingWith } from "../../apps/api/src/engine/handle";
import { emptyState, SlotTakenError } from "../../apps/api/src/engine/types";
import type { AppointmentRow, BotContext, CatalogItem, ContactRow, ConversationRow, EngineStore, FaqRow, NotificationRow, OpeningHour, OrderItemRow, OrderRow, ServiceRow, StoredMessage } from "../../apps/api/src/engine/types";
import { overlaps } from "../../apps/api/src/engine/slots";

export const BUSINESS_ID = "m1", BOT_ID = "b1", PHONE = "+237670000001";

export function seedCatalog(): CatalogItem[] {
  const base = { businessId: BUSINESS_ID, description: null, aiDescription: null, isAvailable: true, imagePath: null, variants: [] as CatalogItem["variants"] };
  return [
    { ...base, id: "i-robe", kind: "product", name: "Robe wax", description: "Robe en tissu wax", priceXaf: 15000, variants: [{ name: "Taille", options: ["S", "M", "L"] }], stockQuantity: 5, category: "robes", imagePath: "robe.jpg" },
    { ...base, id: "i-pagne", kind: "product", name: "Pagne Ankara", priceXaf: 8000, stockQuantity: null, category: "pagnes" },
    { ...base, id: "i-sac", kind: "product", name: "Sac en cuir", priceXaf: 12000, stockQuantity: 0, category: "sacs" },
    { ...base, id: "i-coupe", kind: "service", name: "Coupe femme", priceXaf: 5000, stockQuantity: null, category: "coiffure" }
  ];
}

export class FakeStore implements EngineStore {
  catalog = seedCatalog();
  faqs: FaqRow[] = [{ id: "f1", question: "Livrez-vous à Douala ?", answer: "Oui, nous livrons à Douala sous 48h pour 1 500 FCFA.", keywords: ["livraison", "douala"], isActive: true }];
  hours: OpeningHour[] = [
    ...[1, 2, 3, 4, 5].map((weekday) => ({ weekday, opensAt: "08:00:00", closesAt: "18:00:00", isClosed: false })),
    { weekday: 6, opensAt: "09:00:00", closesAt: "13:00:00", isClosed: false }, { weekday: 0, opensAt: null, closesAt: null, isClosed: true }
  ];
  services: ServiceRow[] = [{ id: "s1", catalogItemId: "i-coupe", durationMinutes: 60, bufferMinutes: 0, isActive: true, item: seedCatalog()[3] }];
  ctx: BotContext = {
    bot: { id: BOT_ID, businessId: BUSINESS_ID, name: "Bot", welcomeMessage: null, isEnabled: true, status: "active" },
    business: { id: BUSINESS_ID, businessName: "Chez Mado", tone: "amical", address: "Bastos", city: "Yaoundé", momoNumber: "670000009", paymentInstructions: "Payez par MTN MoMo.", levels: { faq: true, catalog: true, ai: true } },
    botPhone: "+237699999999"
  };
  contacts: ContactRow[] = [];
  conversations: ConversationRow[] = [];
  messages: StoredMessage[] = [];
  appointments: AppointmentRow[] = [];
  orders: { order: OrderRow; items: OrderItemRow[] }[] = [];
  notifications: NotificationRow[] = [];
  aiLogs: unknown[] = [];
  processed: string[] = [];
  private n = 0;
  private id(p: string) { return `${p}${++this.n}`; }

  async getBotContext(botId: string) { return botId === BOT_ID ? this.ctx : null; }
  async upsertContact(businessId: string, whatsappId: string, displayName?: string) {
    let c = this.contacts.find((x) => x.businessId === businessId && x.whatsappId === whatsappId);
    if (!c) { c = { id: this.id("c"), businessId, whatsappId, displayName: displayName ?? null }; this.contacts.push(c); }
    return c;
  }
  async getContact(id: string) { return this.contacts.find((c) => c.id === id) ?? null; }
  async updateContact(id: string, p: { optedOutAt?: string | null; marketingConsentAt?: string | null; displayName?: string }) { Object.assign(this.contacts.find((c) => c.id === id)!, p); }
  async getOrCreateConversation(botId: string, businessId: string, contactId: string) {
    let c = this.conversations.find((x) => x.botId === botId && x.contactId === contactId && x.status !== "closed");
    if (!c) { c = { id: this.id("v"), botId, businessId, contactId, status: "open", state: emptyState() }; this.conversations.push(c); }
    return JSON.parse(JSON.stringify(c)) as ConversationRow; // copie : comme une vraie base, rien n'est écrit sans updateConversation
  }
  async getConversation(id: string) { const c = this.conversations.find((x) => x.id === id); return c ? (JSON.parse(JSON.stringify(c)) as ConversationRow) : null; }
  async getLatestConversationForContact(contactId: string) { const c = this.conversations.filter((x) => x.contactId === contactId).pop(); return c ? (JSON.parse(JSON.stringify(c)) as ConversationRow) : null; }
  async updateConversation(id: string, p: Partial<ConversationRow>) { Object.assign(this.conversations.find((c) => c.id === id)!, JSON.parse(JSON.stringify(p))); }
  async insertMessage(m: StoredMessage) {
    if (this.messages.some((x) => x.providerMessageId === m.providerMessageId)) return { inserted: false };
    this.messages.push({ ...m, createdAt: new Date().toISOString() }); return { inserted: true };
  }
  async recentMessages(conversationId: string, limit: number) { return this.messages.filter((m) => m.conversationId === conversationId).slice(-limit); }
  async setTranscription(id: string, t: string) { const m = this.messages.find((x) => x.providerMessageId === id); if (m) m.transcription = t; }
  async listFaqs() { return this.faqs; }
  async listCatalog() { return this.catalog; }
  async getCatalogItems(ids: string[]) { return this.catalog.filter((i) => ids.includes(i.id)); }
  async listServices() { return this.services; }
  async listOpeningHours() { return this.hours; }
  async listAppointmentsBetween(_m: string, from: string, to: string) { return this.appointments.filter((a) => a.status === "confirmed" && overlaps(a, { startsAt: from, endsAt: to })); }
  async listUpcomingAppointments(contactId: string, nowIso: string) { return this.appointments.filter((a) => a.contactId === contactId && a.status === "confirmed" && a.startsAt > nowIso); }
  async getAppointment(id: string) { return this.appointments.find((a) => a.id === id) ?? null; }
  async createAppointment(a: Omit<AppointmentRow, "id">) {
    if (this.appointments.some((x) => x.status === "confirmed" && overlaps(x, a))) throw new SlotTakenError("slot_taken");
    const row = { ...a, id: this.id("a") }; this.appointments.push(row); return row;
  }
  async updateAppointment(id: string, p: Partial<AppointmentRow>) { Object.assign(this.appointments.find((a) => a.id === id)!, p); }
  async findDueAppointments(from: string, to: string) { return this.appointments.filter((a) => a.startsAt >= from && a.startsAt <= to); }
  async findFollowUpCandidates(nowIso: string, from: string, to: string) {
    return this.conversations.filter((c) => c.status === "open" && (c.entryPointExpiresAt ?? "") > nowIso && (c.lastInboundAt ?? "") >= from && (c.lastInboundAt ?? "") <= to).map((c) => JSON.parse(JSON.stringify(c)) as ConversationRow);
  }
  async createOrder(order: Omit<OrderRow, "id" | "orderNumber">, items: OrderItemRow[], orderNumber: string) {
    const row: OrderRow = { ...order, id: this.id("o"), orderNumber }; this.orders.push({ order: row, items }); return row;
  }
  async getOrder(orderId: string) { return this.orders.find((o) => o.order.id === orderId) ?? null; }
  async updateOrder(id: string, p: Partial<OrderRow>) { Object.assign(this.orders.find((o) => o.order.id === id)!.order, p); }
  async insertNotification(n: NotificationRow) { this.notifications.push(n); }
  async insertAiLog(l: unknown) { this.aiLogs.push(l); }
  async signedImageUrl(path: string) { return `https://img.test/${path}`; }
  async markWebhookProcessed(eventId: string) { this.processed.push(eventId); }
}

export interface Sent { kind: "text" | "image" | "template"; to: string; text?: string; template?: string; vars?: string[]; key: string }

export class FakeMessenger implements Messenger {
  sent: Sent[] = [];
  media = new Map<string, { data: ArrayBuffer; mime: string }>();
  failNext = 0;
  private n = 0;
  private seen = new Map<string, string>();
  private rec(s: Sent) {
    if (this.failNext > 0) { this.failNext--; throw new Error("réseau coupé"); }
    const prev = this.seen.get(s.key); // idempotence comme Zernio : même clé = pas de second envoi
    if (prev) return { providerMessageId: prev };
    const id = `wamid.out${++this.n}`; this.seen.set(s.key, id); this.sent.push(s); return { providerMessageId: id };
  }
  async sendText(a: { to: string; text: string; idempotencyKey: string }) { return this.rec({ kind: "text", to: a.to, text: a.text, key: a.idempotencyKey }); }
  async sendImage(a: { to: string; imageUrl: string; caption?: string; idempotencyKey: string }) { return this.rec({ kind: "image", to: a.to, text: a.caption, key: a.idempotencyKey }); }
  async sendTemplate(a: { to: string; templateName: string; variables: string[]; idempotencyKey: string }) { return this.rec({ kind: "template", to: a.to, template: a.templateName, vars: a.variables, key: a.idempotencyKey }); }
  async downloadMedia(a: { mediaRef: string }) { const m = this.media.get(a.mediaRef); if (!m) throw new Error("média expiré"); return m; }
  texts() { return this.sent.map((s) => s.text ?? `[template:${s.template}]`); }
  last() { return this.sent[this.sent.length - 1]?.text ?? ""; }
  all() { return this.texts().join("\n---\n"); }
  clear() { this.sent = []; }
}

export class FakeAi implements AiService {
  down = false;
  calls: { task: string }[] = [];
  generateImpl: (req: { task: string; system: string; messages: { content: string }[] }) => string = () => "{}";
  transcribeResult: { text: string; durationSec?: number; lowQuality: boolean } = { text: "je veux une robe wax", durationSec: 5, lowQuality: false };
  description = { garmentOrStyle: "robe", colors: ["rouge"], style: "wax", text: "robe en wax rouge" };
  async generate(req: any) { if (this.down) throw new AiUnavailableError("down"); this.calls.push({ task: req.task }); return { text: this.generateImpl(req), provider: "fake", model: "fake", latencyMs: 1 }; }
  async transcribe() { if (this.down) throw new AiUnavailableError("down"); this.calls.push({ task: "transcribe" }); return this.transcribeResult; }
  async describeImage() { if (this.down) throw new AiUnavailableError("down"); this.calls.push({ task: "vision" }); return this.description; }
  async embed(texts: string[]) { if (this.down) throw new AiUnavailableError("down"); this.calls.push({ task: "embed" }); return texts.map(() => [0.1, 0.2]); }
  async enhanceImage(): Promise<never> { throw new Error("non utilisé"); }
}

export interface World {
  store: FakeStore; messenger: FakeMessenger; ai: FakeAi; deps: EngineDeps;
  clock: { now: Date }; access: { value: BotAccess }; similar: { hits: { itemId: string; score: number }[] }; guard: { ok: boolean };
  say(text: string, extra?: Partial<IncomingJob>): Promise<string>;
  job(text: string, extra?: Partial<IncomingJob>): IncomingJob;
}

export function makeWorld(): World {
  const store = new FakeStore(), messenger = new FakeMessenger(), ai = new FakeAi();
  const clock = { now: new Date("2026-11-23T08:00:00Z") }; // lundi 23 nov. 2026, 09h00 à Yaoundé
  const access = { value: { allowed: true } as BotAccess };
  const similar = { hits: [] as { itemId: string; score: number }[] };
  const guard = { ok: true };
  let seq = 0;
  const deps: EngineDeps = {
    store, messenger, ai,
    getBotAccess: async () => access.value,
    searchSimilar: async () => similar.hits,
    validateGrounded: () => ({ ok: guard.ok }),
    rateLimiter: { allow: async () => true },
    normalizePhone: (r) => `+${String(r).replace(/\D/g, "")}`,
    now: () => clock.now,
    log: () => undefined
  };
  const job = (text: string, extra: Partial<IncomingJob> = {}): IncomingJob => ({
    eventId: `e${++seq}`, botId: BOT_ID, businessId: BUSINESS_ID, from: PHONE, providerMessageId: `wamid.in${seq}`, type: "text", text,
    receivedAt: clock.now.toISOString(), ...extra
  });
  return {
    store, messenger, ai, deps, clock, access, similar, guard, job,
    async say(text, extra) { messenger.clear(); await handleIncomingWith(deps, job(text, extra)); return messenger.all(); }
  };
}
