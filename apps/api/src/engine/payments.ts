/**
 * Confirmation de paiement client.
 * Aujourd'hui : MANUELLE (le commerçant clique « Paiement reçu » dans le tableau de bord → `confirmPaymentReceived`).
 * Plus tard : une source automatique (agrégateur Mobile Money, relevé SMS…) implémente `PaymentConfirmationSource`
 * et appelle `applyPaymentConfirmation` — sans toucher au moteur conversationnel.
 * Règle produit : on ne marque JAMAIS une commande « payée » sans confirmation (manuelle du commerçant ou source fiable).
 */
import type { OrderRow } from "./types";

export interface PaymentEvidence {
  source: string;               // « manual », « mtn_momo », …
  reference?: string;           // référence de transaction
  amountXaf?: number;
  confirmedBy?: string;         // user id du commerçant (manuel)
}

export interface PaymentConfirmationSource {
  readonly name: string;
  /** Cherche une preuve de paiement pour cette commande. `null` = rien trouvé (ce n'est PAS un refus). */
  findEvidence(order: OrderRow): Promise<PaymentEvidence | null>;
}

/** Source manuelle : la preuve est le clic du commerçant. */
export const manualPaymentSource: PaymentConfirmationSource = {
  name: "manual",
  async findEvidence() { return { source: "manual" }; }
};

/** Une preuve automatique n'est acceptée que si le montant couvre le total de la commande. */
export function evidenceCoversOrder(order: OrderRow, ev: PaymentEvidence): boolean {
  if (ev.source === "manual") return true;
  return typeof ev.amountXaf === "number" && ev.amountXaf >= order.totalXaf;
}
