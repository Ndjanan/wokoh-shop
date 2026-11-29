import type { OrderStatus } from "./shared";

export type Tone = "formel" | "amical" | "decontracte";
export interface Business {
  id: string; business_name: string; business_type: string | null; phone: string | null; city: string | null; address: string | null;
  tone: Tone; momo_number: string | null; payment_link: string | null; payment_instructions: string | null;
  levels_enabled: { faq: boolean; catalog: boolean; ai: boolean };
}
export interface Bot { id: string; name: string | null; welcome_message: string | null; is_enabled: boolean; status: "draft" | "pending_connection" | "active" | "paused"; paused_reason: string | null }
export interface WhatsappInfo { phone_number: string | null; connection_status: string | null; connected: boolean }
export interface OnboardingSteps { business: boolean; payment: boolean; product: boolean; faq: boolean; whatsapp: boolean; activated: boolean }
export interface Me {
  user_id: string; role: string; is_staff: boolean; business: Business | null; bot: Bot | null; whatsapp: WhatsappInfo | null;
  onboarding: { steps: OnboardingSteps | null; completed: number; total: number; done: boolean };
}
export interface ItemImage { id: string; position: number; url: string | null; enhanced_url: string | null }
export interface CatalogItem {
  id: string; kind: "product" | "service"; name: string; description: string | null; ai_description: string | null; price_xaf: number;
  variants: { name: string; options: string[] }[]; stock_quantity: number | null; is_available: boolean; category: string | null;
  images: ItemImage[]; service: { duration_minutes: number; buffer_minutes: number; is_active: boolean } | null;
}
export interface Faq { id: string; question: string; answer: string; keywords: string[]; is_active: boolean }
export interface FaqSuggestion { question: string; count: number; last_at: string }
export interface Order {
  id: string; order_number: string; status: OrderStatus; delivery_mode: "delivery" | "pickup"; delivery_address: string | null;
  customer_name: string | null; customer_phone: string | null; total_xaf: number; paid_at: string | null; created_at: string;
}
export interface OrderDetail extends Order { items: { id: string; item_name: string; variant: Record<string, string> | null; quantity: number; unit_price_xaf: number }[] }
export interface Appointment {
  id: string; starts_at: string; ends_at: string; status: "confirmed" | "cancelled" | "rescheduled" | "done";
  contact: { id: string; display_name: string | null; whatsapp_id: string } | null; service: { id: string; name: string; duration_minutes: number } | null;
}
export interface ServiceDuration { catalog_item_id: string; name: string; price_xaf: number; duration_minutes: number | null; buffer_minutes: number; is_active: boolean }
export interface HoursDay { weekday: number; is_closed: boolean; opens_at: string | null; closes_at: string | null }
export interface ConversationSummary {
  id: string; status: "open" | "human_handover" | "closed"; needs_human: boolean; last_message_at: string | null;
  contact: { id: string; display_name: string | null; whatsapp_id: string | null; anonymized: boolean } | null; preview: string | null; last_sender: string | null;
}
export interface ConversationDetail { id: string; status: string; needs_human: boolean; window_open: boolean; contact: ConversationSummary["contact"] }
export interface ChatMessage {
  id: string; direction: "inbound" | "outbound"; sender: "customer" | "bot" | "business"; content_type: string; body: string | null;
  transcription: string | null; delivery_status: string | null; created_at: string;
}
export interface Summary {
  conversations_today: number; handover_waiting: number; orders_pending: number; orders_awaiting_payment: number; upcoming_appointments: number;
  next_appointments: { id: string; starts_at: string; ends_at: string; status: string; contact_name: string | null }[];
  pending_orders: { id: string; order_number: string; status: OrderStatus; total_xaf: number; customer_name: string | null; created_at: string }[];
  bot: { is_enabled: boolean; status: string } | null;
}
export interface PageMeta { page: number; limit: number; has_more: boolean }
