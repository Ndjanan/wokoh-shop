import { BadgeCheck } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "../lib/api";
import { formatXaf } from "../lib/format";
import type { Order } from "../lib/types";
import { useToast } from "./toast";
import { ConfirmDialog } from "./ui";

/**
 * Bouton « Paiement reçu ». Le commerçant confirme qu'il a VU l'argent arriver : l'application ne marque jamais un paiement
 * comme reçu tout seul. Une confirmation évite le clic par erreur ; le bouton se bloque pendant l'envoi (pas de double clic).
 */
export default function PaymentReceivedButton({ orderId, orderNumber, amount, onDone, className = "btn-success w-full" }: {
  orderId: string; orderNumber: string; amount: number; onDone: (order: Order) => void; className?: string;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const order = await api.post<Order & { already_paid?: boolean }>(`/orders/${orderId}/payment-received`);
      toast(order.already_paid ? "Cette commande était déjà marquée comme payée." : "Paiement confirmé. Votre client a été prévenu sur WhatsApp.");
      setOpen(false); onDone(order);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }

  return (
    <>
      <button type="button" className={className} onClick={() => { setError(null); setOpen(true); }}><BadgeCheck size={20} /> Paiement reçu</button>
      <ConfirmDialog open={open} title={`Confirmer le paiement de ${orderNumber} ?`} confirmLabel="Oui, j'ai reçu le paiement" cancelLabel="Pas encore" loading={busy} onConfirm={confirm} onCancel={() => setOpen(false)}>
        <p>Vérifiez que <b>{formatXaf(amount)}</b> est bien arrivé sur votre Mobile Money. Votre client recevra un message de confirmation sur WhatsApp.</p>
        {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-2 font-medium text-red-800">{error}</p>}
      </ConfirmDialog>
    </>
  );
}
