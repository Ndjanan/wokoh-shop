import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import OpeningHoursEditor from "../components/OpeningHoursEditor";
import { useToast } from "../components/toast";
import { Badge, ConfirmDialog, EmptyState, ErrorBox, PageHeader, Spinner } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { addDays, fmtDayLong, fmtDayNumber, fmtDayShort, fmtTime, phoneDisplay, sameDayWat, startOfDayWat, startOfWeekWat } from "../lib/format";
import { useAsync } from "../lib/useAsync";
import type { Appointment, ServiceDuration } from "../lib/types";

type Tab = "agenda" | "horaires" | "services";
const STATUS = { confirmed: ["green", "Confirmé"], rescheduled: ["blue", "Déplacé"], cancelled: ["red", "Annulé"], done: ["gray", "Terminé"] } as const;

function Agenda() {
  const toast = useToast();
  const [weekStart, setWeekStart] = useState(() => startOfWeekWat(new Date()));
  const [day, setDay] = useState(() => startOfDayWat(new Date()));
  const [target, setTarget] = useState<{ a: Appointment; to: "cancelled" | "done" } | null>(null);
  const [busy, setBusy] = useState(false);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart]);
  const { data, error, loading, reload } = useAsync(
    () => api.get<Appointment[]>(`/appointments?from=${encodeURIComponent(weekStart.toISOString())}&to=${encodeURIComponent(addDays(weekStart, 7).toISOString())}`), [weekStart.getTime()]);
  const ofDay = (d: Date) => (data ?? []).filter((a) => sameDayWat(new Date(a.starts_at), d));

  async function apply() {
    if (!target) return; setBusy(true);
    try { await api.patch(`/appointments/${target.a.id}/status`, { status: target.to }); toast(target.to === "done" ? "Rendez-vous terminé." : "Rendez-vous annulé."); setTarget(null); reload(); }
    catch (e) { toast(errorMessage(e), "error"); } finally { setBusy(false); }
  }
  const shift = (n: number) => { const w = addDays(weekStart, n * 7); setWeekStart(w); setDay(w); };

  return (
    <>
      <div className="mb-3 flex items-center justify-between">
        <button className="btn-secondary btn-sm" onClick={() => shift(-1)} aria-label="Semaine précédente"><ChevronLeft size={18} /></button>
        <b>Semaine du {fmtDayNumber(weekStart)} {new Intl.DateTimeFormat("fr-FR", { month: "long", timeZone: "Africa/Douala" }).format(weekStart)}</b>
        <button className="btn-secondary btn-sm" onClick={() => shift(1)} aria-label="Semaine suivante"><ChevronRight size={18} /></button>
      </div>
      <div className="mb-4 grid grid-cols-7 gap-1" role="tablist" aria-label="Jours de la semaine">
        {days.map((d) => { const n = ofDay(d).filter((a) => a.status !== "cancelled").length; const sel = sameDayWat(d, day); return (
          <button key={d.getTime()} role="tab" aria-selected={sel} onClick={() => setDay(d)} className={`flex min-h-[64px] flex-col items-center justify-center rounded-xl border text-sm ${sel ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white"}`}>
            <span className="capitalize">{fmtDayShort(d)}</span><b className="text-lg">{fmtDayNumber(d)}</b><span className={`h-1.5 w-1.5 rounded-full ${n ? (sel ? "bg-white" : "bg-brand-700") : "bg-transparent"}`} />
          </button>); })}
      </div>
      <h2 className="mb-2 text-lg font-bold capitalize">{fmtDayLong(day)}</h2>
      {loading && <Spinner />}
      {error && <ErrorBox message={error} onRetry={reload} />}
      {!loading && !error && ofDay(day).length === 0 && <EmptyState icon={<CalendarDays />} title="Aucun rendez-vous ce jour">Les rendez-vous pris par WhatsApp apparaîtront ici.</EmptyState>}
      <div className="grid gap-3">{ofDay(day).map((a) => { const [tone, label] = STATUS[a.status]; const active = a.status === "confirmed" || a.status === "rescheduled"; return (
        <div key={a.id} className="card">
          <div className="flex items-start justify-between gap-2"><b className="text-xl">{fmtTime(a.starts_at)} – {fmtTime(a.ends_at)}</b><Badge tone={tone}>{label}</Badge></div>
          <p className="mt-1 font-semibold">{a.contact?.display_name ?? "Client"}{a.contact?.whatsapp_id ? <span className="font-normal text-slate-600"> · {phoneDisplay(a.contact.whatsapp_id)}</span> : null}</p>
          <p className="text-slate-700">{a.service?.name ?? "Service"}{a.service ? ` · ${a.service.duration_minutes} min` : ""}</p>
          {active && <div className="mt-3 grid grid-cols-2 gap-2"><button className="btn-success btn-sm" onClick={() => setTarget({ a, to: "done" })}>Terminé</button><button className="btn-danger btn-sm" onClick={() => setTarget({ a, to: "cancelled" })}>Annuler</button></div>}
        </div>); })}</div>
      <ConfirmDialog open={!!target} title={target?.to === "done" ? "Marquer comme terminé ?" : "Annuler ce rendez-vous ?"} confirmLabel={target?.to === "done" ? "Oui, terminé" : "Oui, annuler"} danger={target?.to === "cancelled"} loading={busy} onConfirm={apply} onCancel={() => setTarget(null)}>
        {target?.to === "cancelled" ? "Pensez à prévenir votre client : il ne reçoit pas de message automatique." : null}
      </ConfirmDialog>
    </>
  );
}

function Services() {
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => api.get<ServiceDuration[]>("/services"), []);
  async function patch(s: ServiceDuration, body: Record<string, unknown>) {
    try { await api.patch(`/services/${s.catalog_item_id}`, body); toast("Enregistré."); reload(); } catch (e) { toast(errorMessage(e), "error"); }
  }
  if (loading) return <Spinner />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  if (!data?.length) return <EmptyState title="Aucun service">Ajoutez un article de type « service » dans le catalogue pour régler sa durée ici.</EmptyState>;
  return (
    <div className="grid gap-3">{data.map((s) => (
      <div key={s.catalog_item_id} className="card flex items-center gap-3">
        <b className="min-w-0 flex-1 truncate">{s.name}</b>
        <select className="input w-36" aria-label={`Durée de ${s.name}`} value={s.duration_minutes ?? 30} onChange={(e) => patch(s, { duration_minutes: Number(e.target.value) })}>
          {[...new Set([15, 30, 45, 60, 90, 120, 180, 240, s.duration_minutes ?? 30])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m} min</option>)}
        </select>
      </div>))}</div>
  );
}

export default function AppointmentsPage() {
  const [tab, setTab] = useState<Tab>("agenda");
  return (
    <>
      <PageHeader title="Rendez-vous" />
      <div className="mb-4 grid grid-cols-3 gap-2" role="tablist">
        {([["agenda", "Agenda"], ["horaires", "Horaires"], ["services", "Durées"]] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`min-h-[44px] rounded-xl border font-semibold ${tab === k ? "border-brand-700 bg-brand-50 text-brand-800" : "border-slate-300 bg-white"}`}>{l}</button>)}
      </div>
      {tab === "agenda" ? <Agenda /> : tab === "horaires" ? <OpeningHoursEditor /> : <Services />}
    </>
  );
}
