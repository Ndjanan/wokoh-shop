/** Types internes du moteur conversationnel (IA-2). */
import type { OrderStatus } from "../../../../packages/shared/src/contracts";

export type Tone = "formel" | "amical" | "decontracte";
export type ConversationStatus = "open" | "human_handover" | "closed";

export interface Levels { faq: boolean; catalog: boolean; ai: boolean }

export interface BusinessRow {
  id: string;
  businessName: string;
  businessType?: string | null;
  phone?: string | null;
  city?: string | null;
  address?: string | null;
  tone: Tone;
  momoNumber?: string | null;
  paymentLink?: string | null;
  paymentInstructions?: string | null;
  levels: Levels;
}

export interface BotRow { id: string; businessId: string; name?: string | null; welcomeMessage?: string | null; isEnabled: boolean; status: string }

/** Tout ce qu'il faut savoir d'un bot pour répondre. `botPhone` = numéro WhatsApp du bot (pour les liens de commande). */
export interface BotContext { bot: BotRow; business: BusinessRow; botPhone: string | null }

export interface ContactRow {
  id: string; businessId: string; whatsappId: string; displayName?: string | null;
  marketingConsentAt?: string | null; optedOutAt?: string | null;
}

export interface CartLine { itemId: string; name: string; variant: Record<string, string>; quantity: number; unitPriceXaf: number }

export type Flow = "idle" | "order" | "appointment" | "recommend" | "choose_item" | "cancel_appointment" | "photo_pick";

export interface OrderDraft {
  page?: number; // page de la liste d'articles (8 par page)
  step: "item" | "variants" | "quantity" | "more" | "delivery_mode" | "address" | "name" | "phone" | "confirm";
  pending?: { itemId: string; chosen: Record<string, string>; variantIdx: number };
  deliveryMode?: "delivery" | "pickup";
  address?: string;
  customerName?: string;
  customerPhone?: string;
}

export interface AppointmentDraft {
  step: "service" | "date" | "slot" | "confirm";
  serviceId?: string;
  dates?: string[];          // dates proposées (YYYY-MM-DD)
  date?: string;
  slots?: string[];          // débuts proposés (ISO)
  startsAt?: string;
  rescheduleOf?: string;
}

export interface RecommendDraft {
  step: "occasion" | "budget" | "preference";
  occasion?: string;
  budgetXaf?: number | null; // null = pas de limite
  preference?: string;
}

export interface ConversationState {
  v: 1;
  flow: Flow;
  cart: CartLine[];
  order?: OrderDraft;
  appointment?: AppointmentDraft;
  recommend?: RecommendDraft;
  /** Articles affichés en dernier : « le 2 » désigne le 2e. */
  shown?: string[];
  shownKind?: "items" | "categories" | "appointments";
  shownCategories?: string[];
  cancelChoices?: string[];
  menu?: string[];
  awaitingAlert?: boolean;
  followUpSentAt?: string;
  lastProcessedProviderId?: string;
  /** Compteur de « je n'ai pas compris » d'affilée : après 2, on propose le commerçant. */
  misses: number;
  neutralSentAt?: string;
  handoverNotifiedAt?: string;
  catalogPage?: number;
  lastOutboundSeq?: number;
}

export const emptyState = (): ConversationState => ({ v: 1, flow: "idle", cart: [], misses: 0 });

export interface ConversationRow {
  id: string; botId: string; businessId: string; contactId: string;
  status: ConversationStatus;
  humanHandoverAt?: string | null;
  lastInboundAt?: string | null;
  entryPointExpiresAt?: string | null;
  lastMessageAt?: string | null;
  state: ConversationState;
}

export interface StoredMessage {
  conversationId: string;
  businessId?: string;
  providerMessageId: string;
  direction: "inbound" | "outbound";
  sender: "customer" | "bot" | "business";
  contentType: string;
  body?: string | null;
  mediaPath?: string | null;
  transcription?: string | null;
  templateName?: string | null;
  deliveryStatus?: string | null;
  createdAt?: string;
}

export interface CatalogItem {
  id: string; businessId: string; kind: "product" | "service";
  name: string; description?: string | null; aiDescription?: string | null;
  priceXaf: number; variants: { name: string; options: string[] }[];
  stockQuantity: number | null; isAvailable: boolean; category?: string | null;
  imagePath?: string | null;
}

export interface ServiceRow { id: string; catalogItemId: string; durationMinutes: number; bufferMinutes: number; isActive: boolean; item: CatalogItem }
export interface FaqRow { id: string; question: string; answer: string; keywords: string[]; isActive: boolean }
export interface OpeningHour { weekday: number; opensAt: string | null; closesAt: string | null; isClosed: boolean }

export type AppointmentStatus = "confirmed" | "cancelled" | "rescheduled" | "done";
export interface AppointmentRow {
  id: string; businessId: string; contactId: string; serviceId: string;
  startsAt: string; endsAt: string; status: AppointmentStatus; reminderSentAt?: string | null;
}

export interface OrderRow {
  id: string; businessId: string; contactId: string; conversationId: string | null; orderNumber: string;
  status: OrderStatus; deliveryMode: "delivery" | "pickup"; deliveryAddress?: string | null;
  customerName?: string | null; customerPhone?: string | null; totalXaf: number; paidAt?: string | null;
}
export interface OrderItemRow { orderId?: string; catalogItemId: string | null; itemName: string; variant: Record<string, string>; quantity: number; unitPriceXaf: number }

export interface NotificationRow {
  businessId: string; kind: "handover" | "new_order" | "appointment_booked" | "appointment_cancelled" | "photo_no_match" | "customer_message" | "order_paid";
  title: string; body: string; conversationId?: string | null; orderId?: string | null;
}

export interface AiLogRow {
  businessId: string; conversationId: string; task: string; success: boolean;
  hesitated: boolean; confidence?: number | null; question?: string | null; error?: string | null;
}

export interface EngineStore {
  getBotContext(botId: string): Promise<BotContext | null>;
  upsertContact(businessId: string, whatsappId: string, displayName?: string): Promise<ContactRow>;
  getContact(id: string): Promise<ContactRow | null>;
  updateContact(id: string, patch: { optedOutAt?: string | null; marketingConsentAt?: string | null; displayName?: string }): Promise<void>;
  getOrCreateConversation(botId: string, businessId: string, contactId: string): Promise<ConversationRow>;
  getConversation(id: string): Promise<ConversationRow | null>;
  getLatestConversationForContact(contactId: string): Promise<ConversationRow | null>;
  updateConversation(id: string, patch: Partial<Pick<ConversationRow, "status" | "humanHandoverAt" | "lastInboundAt" | "entryPointExpiresAt" | "state" | "lastMessageAt">>): Promise<void>;
  insertMessage(m: StoredMessage): Promise<{ inserted: boolean }>;
  recentMessages(conversationId: string, limit: number): Promise<StoredMessage[]>;
  setTranscription(providerMessageId: string, transcription: string): Promise<void>;
  listFaqs(businessId: string): Promise<FaqRow[]>;
  listCatalog(businessId: string): Promise<CatalogItem[]>;
  getCatalogItems(ids: string[]): Promise<CatalogItem[]>;
  listServices(businessId: string): Promise<ServiceRow[]>;
  listOpeningHours(businessId: string): Promise<OpeningHour[]>;
  listAppointmentsBetween(businessId: string, fromIso: string, toIso: string): Promise<AppointmentRow[]>;
  listUpcomingAppointments(contactId: string, nowIso: string): Promise<AppointmentRow[]>;
  getAppointment(id: string): Promise<AppointmentRow | null>;
  createAppointment(a: Omit<AppointmentRow, "id">): Promise<AppointmentRow>;
  updateAppointment(id: string, patch: Partial<Pick<AppointmentRow, "status" | "reminderSentAt">>): Promise<void>;
  findDueAppointments(fromIso: string, toIso: string): Promise<AppointmentRow[]>;
  /** Conversations ouvertes issues d'une pub Click-to-WhatsApp, encore dans la fenêtre gratuite, dont le dernier message client date de [fromIso ; toIso]. */
  findFollowUpCandidates(nowIso: string, lastInboundFromIso: string, lastInboundToIso: string): Promise<ConversationRow[]>;
  createOrder(order: Omit<OrderRow, "id" | "orderNumber">, items: OrderItemRow[], orderNumber: string): Promise<OrderRow | { conflict: true }>;
  getOrder(orderId: string): Promise<{ order: OrderRow; items: OrderItemRow[] } | null>;
  updateOrder(id: string, patch: Partial<Pick<OrderRow, "status" | "paidAt">>): Promise<void>;
  insertNotification(n: NotificationRow): Promise<void>;
  insertAiLog(l: AiLogRow): Promise<void>;
  signedImageUrl(path: string): Promise<string | null>;
  markWebhookProcessed(eventId: string): Promise<void>;
  /** Garde la raison du traitement (réussi / ignoré / erreur) dans webhook_events.payload._processing : lue par le diagnostic. Facultatif. */
  recordProcessing?(eventId: string, info: { status: string; detail?: string; attempt?: number }): Promise<void>;
}

/** Accès paresseux (et mis en cache pour la durée d'un message) aux données du commerçant. */
export interface BusinessData0 {
  catalog(): Promise<CatalogItem[]>;
  faqs(): Promise<FaqRow[]>;
  hours(): Promise<OpeningHour[]>;
  services(): Promise<ServiceRow[]>;
}

/** Levée par le store quand le créneau vient d'être pris (contrainte d'exclusion en base). */
export class SlotTakenError extends Error {}
