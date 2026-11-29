import { ShoppingBag } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import PaymentReceivedButton from "../components/PaymentReceivedButton";
import { useSummary } from "../components/SummaryContext";
import { Badge, EmptyState, ErrorBox, PageHeader, Spinner } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { fmtDateTime, formatXaf, phoneDisplay } from "../lib/format";
import { ORDER_STATUS_LABEL_FR, type OrderStatus } from "../lib/shared";
import type { Order } from "../lib/types";

export const statusTone = (s: OrderStatus) => ({ awaiting_payment: "orange", paid: "green", preparing: "blue", delivered: "gray", cancelled: "red" } as const)[s];
const TABS: { v: "" | OrderStatus; label: string }[] = [
  { v: "", label: "Toutes" }, { v: "awaiting_payment", label: "À encaisser" }, { v: "paid", label: "Payées" },
  { v: "preparing", label: "En préparation" }, { v: "delivered", label: "Livrées" }, { v: "cancelled", label: "Annulées" }
];

export default function OrdersPage() {
  const { reload: reloadSummary } = useSummary();
  const [status, setStatus] = useState<"" | OrderStatus>("");
  const [orders, setOrders] = useState<Order[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (p: number, reset: boolean, st: string) => {
    setLoading(true); setError(null);
    try {
      const res = await api.getPage<Order[]>(`/orders?page=${p}&limit=20${st ? `&status=${st}` : ""}`);
      setOrders((prev) => (reset ? res.data : [...prev, ...res.data])); setHasMore(!!res.meta?.has_more); setPage(p);
    } catch (e) { setError(errorMessage(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(1, true, status); }, [status, load]);

  const onPaid = (o: Order) => { setOrders((prev) => (status === "awaiting_payment" ? prev.filter((x) => x.id !== o.id) : prev.map((x) => (x.id === o.id ? o : x)))); reloadSummary(); };

  return (
    <>
      <PageHeader title="Mes commandes" subtitle="Les commandes reçues par WhatsApp." />
      <div className="-mx-4 mb-4 flex gap-2 overflow-x-auto px-4 pb-1" role="tablist" aria-label="Filtrer par statut">
        {TABS.map((t) => <button key={t.v} role="tab" aria-selected={status === t.v} onClick={() => setStatus(t.v)} className={`min-h-[44px] shrink-0 rounded-full border px-4 font-semibold ${status === t.v ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white"}`}>{t.label}</button>)}
      </div>
      {error && <ErrorBox message={error} onRetry={() => void load(1, true, status)} />}
      {!error && !loading && orders.length === 0 && <EmptyState icon={<ShoppingBag />} title="Aucune commande ici">Quand un client commandera par WhatsApp, sa commande apparaîtra ici.</EmptyState>}
      <div className="grid gap-3">
        {orders.map((o) => (
          <div key={o.id} className="card">
            <Link to={`/commandes/${o.id}`} className="block">
              <div className="flex items-start justify-between gap-2"><b className="text-lg">{o.order_number}</b><Badge tone={statusTone(o.status)}>{ORDER_STATUS_LABEL_FR[o.status]}</Badge></div>
              <p className="mt-1 text-slate-800">{o.customer_name ?? "Client"}{o.customer_phone ? ` · ${phoneDisplay(o.customer_phone)}` : ""}</p>
              <p className="mt-0.5 flex items-center justify-between text-sm text-slate-600"><span>{fmtDateTime(o.created_at)} · {o.delivery_mode === "delivery" ? "Livraison" : "Retrait"}</span><b className="text-base text-slate-900">{formatXaf(o.total_xaf)}</b></p>
            </Link>
            {o.status === "awaiting_payment" && <div className="mt-3"><PaymentReceivedButton orderId={o.id} orderNumber={o.order_number} amount={o.total_xaf} onDone={onPaid} /></div>}
          </div>
        ))}
      </div>
      {loading && <Spinner />}
      {!loading && hasMore && <button className="btn-secondary mt-4 w-full" onClick={() => void load(page + 1, false, status)}>Voir plus de commandes</button>}
    </>
  );
}
