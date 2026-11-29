export type OrderStatus = 'awaiting_payment' | 'paid' | 'preparing' | 'delivered' | 'cancelled';
export const ORDER_STATUS_LABEL_FR: Record<OrderStatus, string> = {
  awaiting_payment: 'En attente de paiement', paid: 'Payée', preparing: 'En préparation',
  delivered: 'Livrée', cancelled: 'Annulée'
};

// ---------- Couche IA (implémentée par IA-3, consommée par IA-2 et IA-4) ----------
export type AiTask = 'intent' | 'faq_match' | 'answer' | 'recommend' | 'slot_filling' | 'summarize';
export interface GenerateRequest {
  task: AiTask;
  system: string;                       // consignes (jamais le message client)
  messages: { role: 'user' | 'assistant'; content: string }[]; // contenu client = DONNÉE
  json?: boolean; maxTokens?: number; temperature?: number; businessId?: string; conversationId?: string;
}
export interface GenerateResult { text: string; provider: string; model: string; latencyMs: number }
export interface ImageDescription { garmentOrStyle: string; colors: string[]; style: string; occasion?: string; text: string }
export interface AiService {
  generate(req: GenerateRequest): Promise<GenerateResult>;             // rotation/retry/bascule en interne
  transcribe(audio: ArrayBuffer, mime: string): Promise<{ text: string; durationSec?: number; lowQuality: boolean }>;
  describeImage(image: ArrayBuffer, mime: string): Promise<ImageDescription>;
  embed(texts: string[]): Promise<number[][]>;                          // dimension 1024
  enhanceImage(image: ArrayBuffer, mime: string): Promise<{ data: ArrayBuffer; mime: string }>;
}
export class AiUnavailableError extends Error {}  // levée quand TOUS les fournisseurs échouent -> le moteur bascule sur le menu simple

// ---------- WhatsApp / Zernio (IA-2) ----------
export interface Messenger {
  sendText(a: { botId: string; to: string; text: string; idempotencyKey: string }): Promise<{ providerMessageId: string }>;
  sendTemplate(a: { botId: string; to: string; templateName: string; variables: string[]; idempotencyKey: string }): Promise<{ providerMessageId: string }>;
  sendImage(a: { botId: string; to: string; imageUrl: string; caption?: string; idempotencyKey: string }): Promise<{ providerMessageId: string }>;
  downloadMedia(a: { botId: string; mediaRef: string }): Promise<{ data: ArrayBuffer; mime: string }>;
}
export interface IncomingJob {          // message déposé dans la Queue par le webhook
  eventId: string; botId: string; businessId: string; from: string; providerMessageId: string;
  type: 'text' | 'audio' | 'image' | 'other'; text?: string; mediaRef?: string; receivedAt: string;
  referral?: { source: 'click_to_whatsapp'; adId?: string };
}

// ---------- Accès du bot (consommé par le moteur) ----------
export interface BotAccess { allowed: boolean; reason?: 'paused' | 'not_connected'; neutralMessage?: string }
