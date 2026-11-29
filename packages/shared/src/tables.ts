/**
 * Types des lignes de la base (miroir des migrations 0001–0099, IA-1).
 *
 * Conventions :
 *  - `uuid` et dates (`timestamptz`) sont des `string` (ISO 8601 UTC) côté JSON/supabase-js ;
 *  - montants = entiers en FCFA (XAF), colonnes suffixées `_xaf` ;
 *  - `null` = colonne nullable en base.
 * Les tables ajoutées par les autres IA (ai_provider_status…) sont décrites par leurs auteurs.
 */
import type { OrderStatus } from './contracts';

export type Iso = string; // ISO 8601 UTC, ex. '2026-11-19T10:00:00Z'
export type Uuid = string;
export type Json = string | number | boolean | null | { [key: string]: Json } | Json[];

// ---------- Énumérations (valeurs EXACTES des contraintes CHECK) ----------
export type UserRole = 'member' | 'admin';
export type Tone = 'formel' | 'amical' | 'decontracte';
export type BotStatus = 'draft' | 'pending_connection' | 'active' | 'paused';
export type CatalogKind = 'product' | 'service';
export type EmbeddingSource = 'text' | 'image';
export type ConversationStatus = 'open' | 'human_handover' | 'closed';
export type MessageDirection = 'inbound' | 'outbound';
export type MessageSender = 'customer' | 'bot' | 'business';
export type DeliveryMode = 'delivery' | 'pickup';
export type AppointmentStatus = 'confirmed' | 'cancelled' | 'rescheduled' | 'done';

/** Champs communs à toutes les tables métier. */
export interface BaseRow {
  id: Uuid;
  created_at: Iso;
  updated_at: Iso;
}

export interface LevelsEnabled {
  faq: boolean;
  catalog: boolean;
  ai: boolean;
}

/** `[{ name: 'Taille', options: ['S', 'M'] }]` */
export interface CatalogVariant {
  name: string;
  options: string[];
}

// ---------- Tables ----------
export interface ProfileRow extends BaseRow {
  /** = auth.users.id */
  role: UserRole;
  full_name: string | null;
  phone: string | null;
}

export interface AppSettingRow extends BaseRow {
  key: string;
  value: Json;
  description: string | null;
}

export interface BusinessRow extends BaseRow {
  owner_user_id: Uuid;
  business_name: string;
  business_type: string | null;
  phone: string | null;
  city: string | null;
  address: string | null;
  tone: Tone;
  momo_number: string | null;
  payment_link: string | null;
  payment_instructions: string | null;
  levels_enabled: LevelsEnabled;
  next_order_number: number;
  deleted_at: Iso | null;
}

export interface BotRow extends BaseRow {
  business_id: Uuid;
  name: string;
  welcome_message: string | null;
  is_enabled: boolean;
  status: BotStatus;
  paused_reason: string | null;
}

export interface WhatsappAccountRow extends BaseRow {
  bot_id: Uuid;
  business_id: Uuid;
  phone_number: string | null;
  zernio_profile_id: string | null;
  zernio_account_id: string | null;
  connection_status: string;
  coexistence: boolean;
}

export interface CatalogItemRow extends BaseRow {
  business_id: Uuid;
  kind: CatalogKind;
  name: string;
  description: string | null;
  ai_description: string | null;
  price_xaf: number;
  variants: CatalogVariant[];
  /** null = stock illimité */
  stock_quantity: number | null;
  is_available: boolean;
  category: string | null;
  deleted_at: Iso | null;
}

export interface CatalogItemImageRow extends BaseRow {
  business_id: Uuid;
  item_id: Uuid;
  storage_path: string;
  enhanced_storage_path: string | null;
  position: number;
}

export interface CatalogEmbeddingRow extends BaseRow {
  business_id: Uuid;
  item_id: Uuid;
  source: EmbeddingSource;
  content: string | null;
  /** vector(1024) — sérialisé `[0.1, ...]` par PostgREST */
  embedding: number[] | string;
}

export interface ServiceRow extends BaseRow {
  business_id: Uuid;
  catalog_item_id: Uuid;
  duration_minutes: number;
  buffer_minutes: number;
  is_active: boolean;
}

export interface OpeningHoursRow extends BaseRow {
  business_id: Uuid;
  /** 0 = dimanche … 6 = samedi */
  weekday: number;
  /** 'HH:MM:SS' */
  opens_at: string | null;
  closes_at: string | null;
  is_closed: boolean;
}

export interface FaqRow extends BaseRow {
  business_id: Uuid;
  question: string;
  answer: string;
  keywords: string[];
  is_active: boolean;
}

export interface ContactRow extends BaseRow {
  business_id: Uuid;
  /** E.164, ex. '+237670000011' (ou 'anonymized:<id>' après anonymisation) */
  whatsapp_id: string;
  display_name: string | null;
  marketing_consent_at: Iso | null;
  opted_out_at: Iso | null;
  anonymized_at: Iso | null;
}

export interface ConversationRow extends BaseRow {
  business_id: Uuid;
  bot_id: Uuid;
  contact_id: Uuid;
  status: ConversationStatus;
  human_handover_at: Iso | null;
  last_inbound_at: Iso | null;
  entry_point_expires_at: Iso | null;
  state: Record<string, Json>;
  last_message_at: Iso | null;
}

export interface MessageRow extends BaseRow {
  business_id: Uuid;
  conversation_id: Uuid;
  provider_message_id: string | null;
  direction: MessageDirection;
  sender: MessageSender;
  content_type: string;
  body: string | null;
  media_path: string | null;
  transcription: string | null;
  template_name: string | null;
  delivery_status: string | null;
}

export interface OrderRow extends BaseRow {
  business_id: Uuid;
  contact_id: Uuid;
  conversation_id: Uuid | null;
  /** 'CMD-0001' — généré par trigger si absent */
  order_number: string;
  status: OrderStatus;
  delivery_mode: DeliveryMode | null;
  delivery_address: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  total_xaf: number;
  paid_at: Iso | null;
  deleted_at: Iso | null;
}

export interface OrderItemRow extends BaseRow {
  business_id: Uuid;
  order_id: Uuid;
  catalog_item_id: Uuid | null;
  item_name: string;
  variant: Record<string, Json> | null;
  quantity: number;
  unit_price_xaf: number;
}

export interface AppointmentRow extends BaseRow {
  business_id: Uuid;
  contact_id: Uuid;
  service_id: Uuid;
  starts_at: Iso;
  ends_at: Iso;
  status: AppointmentStatus;
  reminder_sent_at: Iso | null;
}

export interface AiLogRow extends BaseRow {
  business_id: Uuid;
  conversation_id: Uuid | null;
  provider: string | null;
  model: string | null;
  task: string | null;
  latency_ms: number | null;
  success: boolean;
  error: string | null;
  hesitated: boolean;
  /** 0..1 */
  confidence: number | null;
  question: string | null;
}

export interface WebhookEventRow extends BaseRow {
  provider: string;
  event_id: string;
  payload: Json | null;
  processed_at: Iso | null;
}

export interface AuditLogRow extends BaseRow {
  actor_user_id: Uuid | null;
  business_id: Uuid | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  metadata: Record<string, Json>;
}

/** Nom de table -> type de ligne (utile pour des helpers génériques). */
export interface TableRows {
  profiles: ProfileRow;
  app_settings: AppSettingRow;
  businesses: BusinessRow;
  bots: BotRow;
  whatsapp_accounts: WhatsappAccountRow;
  catalog_items: CatalogItemRow;
  catalog_item_images: CatalogItemImageRow;
  catalog_embeddings: CatalogEmbeddingRow;
  services: ServiceRow;
  opening_hours: OpeningHoursRow;
  faqs: FaqRow;
  contacts: ContactRow;
  conversations: ConversationRow;
  messages: MessageRow;
  orders: OrderRow;
  order_items: OrderItemRow;
  appointments: AppointmentRow;
  ai_logs: AiLogRow;
  webhook_events: WebhookEventRow;
  audit_logs: AuditLogRow;
}
export type TableName = keyof TableRows;

// ---------- Réglages (app_settings) ----------
/** Clés et types des valeurs de `app_settings` (valeurs par défaut : migration 0007). */
export interface AppSettingsValues {
}
export type AppSettingKey = keyof AppSettingsValues;


/** Dimension des embeddings (colonne `catalog_embeddings.embedding`). */
export const EMBEDDING_DIMENSION = 1024;

/** Buckets Supabase Storage (privés), chemins `<business_id>/<fichier>`. */
export const STORAGE_BUCKETS = {
  catalogImages: 'catalog-images',
  catalogImagesEnhanced: 'catalog-images-enhanced',
  incomingMedia: 'incoming-media'
} as const;
export type StorageBucket = (typeof STORAGE_BUCKETS)[keyof typeof STORAGE_BUCKETS];

/** Codes d'erreur API communs (corps `{ error: { code, message } }`). */
export type ApiErrorCode =
  | 'unauthorized'
  | 'invalid_token'
  | 'token_expired'
  | 'forbidden'
  | 'business_not_found'
  | 'admin_required'
  | 'rate_limited'
  | 'not_found'
  | 'validation_error'
  | 'server_error'
  | (string & {});

export interface ApiErrorBody {
  error: { code: ApiErrorCode; message: string };
}
export interface ApiOkBody<T> {
  data: T;
}
