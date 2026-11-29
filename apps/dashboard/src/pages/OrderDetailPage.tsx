import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import PaymentReceivedButton from "../components/PaymentReceivedButton";
import { useSummary } from "../components/SummaryContext";
import { useToast } from "../components/toast";
import { Badge, Button, ConfirmDialog, ErrorBox, Spinner } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { fmtDateTime, formatXaf, phoneDisplay } from "../lib/format";
import { ORDER_STATUS_LABEL_FR, type OrderStatus } from "../lib/shared";
import { useAsync } from "../lib/useAsync";
import type { OrderDetail } from "../lib/types";
import { statusTone } from "./OrdersPage";

// Même règle que l'API (qui reste l'autorité). « Payée » n'est jamais proposé ici : uniquement via « Paiement reçu ».
const NEXT: Record<OrderStatus, { to: OrderStatus; label: string; danger?: boolean }[]> = {
  awaiting_payment: [{ to: "preparing", label: "Préparer sans attendre le paiement" }, { to: "cancelled", label: "Annuler la commande", danger: true }],
  paid: [{ to: "preparing", label: "Passer en préparation" }, { to: "delivered", label: "Marquer comme livrée" }, { to: "cancelled", label: "Annuler la commande", danger: true }],
  preparing: [{ to: "delivered", label: "Marquer comme livrée" }, { to: "cancelled", label: "Annuler la commande", danger: true }],
  delivered: [], cancelled: []
};

export default function OrderDetailPage() {
  const { id } = useParams();
  const toast = useToast();
  const { reload: reloadSummary } = useSummary();
  const { data: order, error, loading, reload } = useAsync(() => api.get<OrderDetail>(`/orders/${id}`), [id]);
  const [busy, setBusy] = useState<OrderStatus | null>(null);
  const [cancelAsk, setCancelAsk] = useState(false);

  async function change(to: OrderStatus) {
    setBusy(to);
    try { await api.patch(`/orders/${id}/status`, { status: to }); toast(`Commande : ${ORDER_STATUS_LABEL_FR[to].toLowerCase()}.`); setCancelAsk(false); reload(); reloadSummary(); }
    catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(null); }
  }

  if (loading) return <Spinner />;
  if (error || !order) return <ErrorBox message={error ?? "Commande introuvable."} onRetry={reload} />;
  const actions = NEXT[order.status];

  return (
    <div className="space-y-4">
      <Link to="/commandes" className="inline-flex min-h-[44px] items-center gap-1 font-semibold text-brand-800"><ArrowLeft size={20} /> Toutes les commandes</Link>
      <div className="flex items-start justify-between gap-2"><h1 className="text-2xl font-extrabold">{order.order_number}</h1><Badge tone={statusTone(order.status)}>{ORDER_STATUS_LABEL_FR[order.status]}</Badge></div>

      <div className="card space-y-1">
        <b className="block text-lg">{order.customer_name ?? "Client"}</b>
        {order.customer_phone && <a className="inline-flex min-h-[44px] items-center font-semibold text-brand-800 underline" href={`tel:${order.customer_phone}`}>{phoneDisplay(order.customer_phone)}</a>}
        <p className="text-slate-700">{order.delivery_mode === "delivery" ? `Livraison : ${order.delivery_address ?? "adresse non précisée"}` : "Retrait en boutique"}</p>
        <p className="text-sm text-slate-600">Commandée le {fmtDateTime(order.created_at)}{order.paid_at ? ` · payée le ${fmtDateTime(order.paid_at)}` : ""}</p>
      </div>

      <div className="card">
        <b className="mb-2 block">Articles</b>
        <ul className="divide-y divide-slate-100">{order.items.map((i) => (
          <li key={i.id} className="flex justify-between gap-3 py-2"><span>{i.quantity} × {i.item_name}{i.variant ? <span className="block text-sm text-slate-600">{Object.entries(i.variant).map(([k, v]) => `${k} : ${v}`).join(" · ")}</span> : null}</span><b className="shrink-0">{formatXaf(i.quantity * i.unit_price_xaf)}</b></li>))}</ul>
        <p className="mt-2 flex justify-between border-t border-slate-200 pt-3 text-lg font-extrabold"><span>Total</span><span>{formatXaf(order.total_xaf)}</span></p>
      </div>

      {order.status === "awaiting_payment" && (
        <div className="space-y-2"><p className="text-slate-700">Le client doit payer sur votre numéro Mobile Money. Dès que l'argent est arrivé :</p>
          <PaymentReceivedButton orderId={order.id} orderNumber={order.order_number} amount={order.total_xaf} onDone={() => { reload(); reloadSummary(); }} /></div>
      )}
      {actions.length > 0 && (
        <div className="grid gap-2">{actions.map((a) => a.danger
          ? <button key={a.to} className="btn-danger" onClick={() => setCancelAsk(true)}>{a.label}</button>
          : <Button key={a.to} className="btn-secondary" loading={busy === a.to} onClick={() => change(a.to)}>{a.label}</Button>)}</div>
      )}
      <ConfirmDialog open={cancelAsk} title="Annuler cette commande ?" confirmLabel="Oui, annuler la commande" danger loading={busy === "cancelled"} onConfirm={() => change("cancelled")} onCancel={() => setCancelAsk(false)}>Cette action est définitive.</ConfirmDialog>
    </div>
  );
}
