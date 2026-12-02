import { CalendarDays, ChevronRight, MessageCircle, ShoppingBag, TriangleAlert } from "lucide-react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { useSummary } from "../components/SummaryContext";
import { Badge, EmptyState, ErrorBox, Spinner } from "../components/ui";
import { fmtDateTime, fmtDayLong, formatXaf } from "../lib/format";
import { ORDER_STATUS_LABEL_FR } from "../lib/shared";

function Stat({ to, icon, value, label }: { to: string; icon: React.ReactNode; value: number; label: string }) {
  return (
    <Link to={to} className="card flex flex-col gap-1 hover:-translate-y-1 hover:shadow-soft">
      <span className="mb-1 grid h-10 w-10 place-items-center rounded-full border-[1.5px] border-brand-200 bg-white text-brand-700">{icon}</span>
      <strong className="text-3xl font-extrabold leading-none">{value}</strong>
      <span className="text-sm font-medium text-slate-700">{label}</span>
    </Link>
  );
}

export default function HomePage() {
  const { me } = useAuth();
  const { summary, error, loading, reload } = useSummary();
  const ob = me?.onboarding;
  const bot = me?.bot;

  return (
    <>
      {/* Bandeau dégradé bleu : même langage visuel que les bandeaux du site vitrine */}
      <div className="hero-grad relative mb-4 overflow-hidden rounded-[20px] px-6 py-6 text-white">
        <span aria-hidden className="absolute -right-16 -top-16 h-56 w-56 rounded-full bg-white/10" />
        <p className="relative text-sm font-bold text-[#A9C3FF]">{fmtDayLong(new Date())}</p>
        <h1 className="relative mt-1 text-3xl font-extrabold leading-tight">Bonjour, {me?.business?.business_name} 👋</h1>
      </div>

      {ob && !ob.done && (
        <Link to="/demarrage" className="mb-4 flex items-center gap-3 rounded-2xl bg-navy p-4 text-white transition hover:bg-brand-800">
          <div className="min-w-0 flex-1"><b className="block text-lg">Terminez la configuration</b><span>{ob.completed} étapes sur {ob.total} faites — il en reste {ob.total - ob.completed}.</span></div>
          <ChevronRight />
        </Link>
      )}

      <div className={`mb-4 flex items-center gap-3 rounded-2xl border p-4 ${bot?.is_enabled ? "border-emerald-200 bg-emerald-50" : "border-slate-200 bg-white"}`}>
        <span className={`h-3 w-3 shrink-0 rounded-full ${bot?.is_enabled ? "bg-emerald-600" : "bg-slate-400"}`} />
        <div className="min-w-0 flex-1"><b>{bot?.is_enabled ? "Votre assistant WhatsApp est actif" : "Votre assistant est en pause"}</b>
          <p className="text-sm text-slate-700">{bot?.is_enabled ? "Il répond à vos clients, même quand vous êtes occupé." : "Il ne répond pas à vos clients pour le moment."}</p></div>
        <Link to="/parametres" className="btn-secondary btn-sm">Gérer</Link>
      </div>

      {loading && !summary && <Spinner />}
      {error && !summary && <ErrorBox message={error} onRetry={reload} />}

      {summary && (
        <>
          {summary.handover_waiting > 0 && (
            <Link to="/conversations" className="mb-4 flex items-center gap-3 rounded-2xl border-2 border-red-300 bg-red-50 p-4 text-red-900">
              <TriangleAlert className="shrink-0" />
              <div className="flex-1"><b className="block">{summary.handover_waiting === 1 ? "1 client attend votre réponse" : `${summary.handover_waiting} clients attendent votre réponse`}</b><span className="text-sm">L'assistant a passé la main. Répondez-leur directement.</span></div>
              <ChevronRight />
            </Link>
          )}

          <div className="mb-5 grid grid-cols-3 gap-3">
            <Stat to="/conversations" icon={<MessageCircle />} value={summary.conversations_today} label="Conversations aujourd'hui" />
            <Stat to="/commandes" icon={<ShoppingBag />} value={summary.orders_pending} label="Commandes à traiter" />
            <Stat to="/rendez-vous" icon={<CalendarDays />} value={summary.upcoming_appointments} label="Rendez-vous à venir" />
          </div>

          <section className="mb-5">
            <div className="mb-2 flex items-center justify-between"><h2 className="text-lg font-bold">Commandes à traiter</h2><Link to="/commandes" className="inline-flex min-h-[44px] items-center font-semibold text-brand-700">Tout voir</Link></div>
            {summary.pending_orders.length === 0 ? <EmptyState title="Aucune commande en attente">Les commandes reçues par WhatsApp apparaîtront ici.</EmptyState> : (
              <div className="grid gap-2">{summary.pending_orders.map((o) => (
                <Link key={o.id} to={`/commandes/${o.id}`} className="card flex items-center gap-3">
                  <div className="min-w-0 flex-1"><b className="block truncate">{o.order_number} · {o.customer_name ?? "Client"}</b><span className="text-sm text-slate-600">{formatXaf(o.total_xaf)}</span></div>
                  <Badge tone={o.status === "awaiting_payment" ? "orange" : "blue"}>{ORDER_STATUS_LABEL_FR[o.status]}</Badge>
                </Link>))}</div>
            )}
          </section>

          <section>
            <div className="mb-2 flex items-center justify-between"><h2 className="text-lg font-bold">Prochains rendez-vous</h2><Link to="/rendez-vous" className="inline-flex min-h-[44px] items-center font-semibold text-brand-700">Tout voir</Link></div>
            {summary.next_appointments.length === 0 ? <EmptyState title="Aucun rendez-vous à venir">Les rendez-vous pris par vos clients s'afficheront ici.</EmptyState> : (
              <div className="grid gap-2">{summary.next_appointments.map((a) => (
                <div key={a.id} className="card flex items-center gap-3"><CalendarDays className="text-brand-700" /><div><b className="block">{a.contact_name ?? "Client"}</b><span className="text-sm text-slate-600">{fmtDateTime(a.starts_at)}</span></div></div>))}</div>
            )}
          </section>
        </>
      )}
    </>
  );
}
