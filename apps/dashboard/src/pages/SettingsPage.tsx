import { CheckCircle2, XCircle, CircleDashed } from "lucide-react";
import { Link } from "react-router-dom";
import { useEffect, useState, type FormEvent } from "react";
import OpeningHoursEditor from "../components/OpeningHoursEditor";
import { useSummary } from "../components/SummaryContext";
import { useToast } from "../components/toast";
import { Badge, Button, ErrorBox, Field, PageHeader, Spinner, Toggle } from "../components/ui";
import { useAuth } from "../auth/AuthProvider";
import { api, errorMessage } from "../lib/api";
import { phoneDisplay } from "../lib/format";
import { useAsync } from "../lib/useAsync";
import type { Bot, Business, Tone, WhatsappInfo } from "../lib/types";

interface SettingsData { business: Business; bot: Bot | null; whatsapp: WhatsappInfo | null }
export const BUSINESS_TYPES = ["Boutique de vêtements", "Salon de coiffure", "Restaurant", "Hôtel", "Commerce de proximité", "Autre"];
const TONES: { v: Tone; label: string; example: string }[] = [
  { v: "formel", label: "Formel", example: "« Bonjour, comment puis-je vous aider ? »" },
  { v: "amical", label: "Amical", example: "« Bonjour 👋 Que puis-je faire pour vous ? »" },
  { v: "decontracte", label: "Décontracté", example: "« Salut ! Dis-moi ce qu'il te faut 😊 »" }
];

export default function SettingsPage() {
  const toast = useToast();
  const { refreshMe, signOut } = useAuth();
  const { reload: reloadSummary } = useSummary();
  const { data, error, loading, reload } = useAsync(() => api.get<SettingsData>("/settings"), []);
  const [f, setF] = useState({ business_name: "", business_type: "", phone: "", city: "", address: "", tone: "amical" as Tone, momo_number: "", payment_link: "", payment_instructions: "", bot_name: "", welcome_message: "", faq: true, catalog: true, ai: true });
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [toggling, setToggling] = useState(false);
  const [connecting, setConnecting] = useState(false);

  useEffect(() => {
    if (!data) return;
    const m = data.business;
    setF({ business_name: m.business_name, business_type: m.business_type ?? "", phone: phoneDisplay(m.phone), city: m.city ?? "", address: m.address ?? "", tone: m.tone, momo_number: phoneDisplay(m.momo_number), payment_link: m.payment_link ?? "", payment_instructions: m.payment_instructions ?? "",
      bot_name: data.bot?.name ?? "", welcome_message: data.bot?.welcome_message ?? "", faq: m.levels_enabled.faq, catalog: m.levels_enabled.catalog, ai: m.levels_enabled.ai });
  }, [data]);
  // À l'ouverture (ou au retour de Zernio : ?connected=1) : si WhatsApp n'est pas marqué connecté, on vérifie chez Zernio.
  // Un numéro déjà connecté là-bas est alors relié automatiquement, sans rien faire.
  const waConnected = data?.whatsapp?.connected;
  useEffect(() => {
    if (!data || waConnected) return;
    let alive = true;
    api.get<{ connected: boolean }>("/whatsapp/status").then(async (st) => { if (alive && st.connected) { await refreshMe(); reload(); } }).catch(() => undefined);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!data, waConnected]);
  // Numéro connecté : on vérifie en douce (au plus 1 fois/heure côté serveur) que Zernio envoie bien les messages à l'assistant.
  useEffect(() => {
    if (waConnected) void api.post("/whatsapp/webhook", {}).catch(() => undefined);
  }, [waConnected]);
  const [repairing, setRepairing] = useState(false);
  async function repairWebhook() {
    setRepairing(true);
    try { await api.post("/whatsapp/webhook", { force: true }); toast("Réception des messages vérifiée et réparée."); }
    catch (err) { toast(errorMessage(err), "error"); } finally { setRepairing(false); }
  }
  type DiagStep = { id: string; label: string; ok: boolean | null; detail: string; fix?: string };
  const [diag, setDiag] = useState<DiagStep[] | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  async function runDiag() {
    setDiagLoading(true);
    try { setDiag((await api.get<{ steps: DiagStep[] }>("/whatsapp/diagnostic")).steps); }
    catch (err) { toast(errorMessage(err), "error"); } finally { setDiagLoading(false); }
  }
  const up = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));

  async function save(e: FormEvent) {
    e.preventDefault();
    const er: Record<string, string> = {};
    if (f.business_name.trim().length < 2) er.business_name = "Entrez le nom de votre commerce.";
    if (f.payment_link.trim() && !/^https:\/\//i.test(f.payment_link.trim())) er.payment_link = "Le lien doit commencer par https://";
    if (f.welcome_message.trim().length === 0 && data?.bot) er.welcome_message = "Écrivez un message d'accueil.";
    setErrors(er);
    if (Object.keys(er).length) return;
    setSaving(true);
    try {
      await api.patch("/settings", {
        business: { business_name: f.business_name.trim(), business_type: f.business_type, phone: f.phone, city: f.city, address: f.address, tone: f.tone, momo_number: f.momo_number, payment_link: f.payment_link, payment_instructions: f.payment_instructions, levels_enabled: { faq: f.faq, catalog: f.catalog, ai: f.ai } },
        ...(data?.bot ? { bot: { name: f.bot_name.trim() || f.business_name.trim(), welcome_message: f.welcome_message.trim() } } : {})
      });
      toast("Paramètres enregistrés."); await refreshMe(); reload();
    } catch (err) { toast(errorMessage(err), "error"); } finally { setSaving(false); }
  }

  async function toggleBot(enabled: boolean) {
    setToggling(true);
    try { await api.patch("/bot/enabled", { enabled }); toast(enabled ? "Votre assistant est activé." : "Votre assistant est en pause."); await refreshMe(); reload(); reloadSummary(); }
    catch (err) { toast(errorMessage(err), "error"); } finally { setToggling(false); }
  }

  async function connect() {
    setConnecting(true);
    try {
      const r = await api.post<{ url: string | null; connected?: boolean }>("/whatsapp/connect");
      if (r.connected || !r.url) { toast("Votre numéro WhatsApp est relié."); await refreshMe(); reload(); setConnecting(false); return; }
      window.location.assign(r.url);
    } catch (err) { toast(errorMessage(err), "error"); setConnecting(false); }
  }

  if (loading) return <Spinner />;
  if (error || !data) return <ErrorBox message={error ?? "Impossible de charger vos paramètres."} onRetry={reload} />;
  const bot = data.bot; const wa = data.whatsapp;

  return (
    <>
      <PageHeader title="Paramètres" subtitle="Réglez votre commerce et votre assistant." />

      <section className="card mb-4 flex items-center gap-3">
        <div className="min-w-0 flex-1"><b className="block text-lg">Mon assistant WhatsApp</b><span className="text-slate-700">{bot?.is_enabled ? "Actif : il répond à vos clients." : "En pause : il ne répond pas."}</span></div>
        <Toggle checked={!!bot?.is_enabled} onChange={toggleBot} disabled={toggling || !bot} label="Activer mon assistant" />
      </section>

      <section className="card mb-4 space-y-2">
        <div className="flex items-center justify-between gap-2"><b className="text-lg">WhatsApp</b>{wa?.connected ? <Badge tone="green">Connecté</Badge> : <Badge tone="orange">Non connecté</Badge>}</div>
        {wa?.connected ? <p>Numéro connecté : <b>{phoneDisplay(wa.phone_number)}</b></p> : <p className="text-slate-700">Connectez le numéro WhatsApp Business de votre commerce pour que l'assistant puisse répondre.</p>}
        <Button className={wa?.connected ? "btn-secondary w-full" : "btn-primary w-full"} loading={connecting} onClick={connect}>{wa?.connected ? "Reconnecter mon numéro" : "Connecter mon WhatsApp"}</Button>
        {wa?.connected && <Button className="btn-ghost btn-sm w-full" loading={repairing} onClick={repairWebhook}>L'assistant ne répond pas ? Réparer la réception des messages</Button>}
        {wa?.connected && <Button className="btn-secondary btn-sm w-full" loading={diagLoading} onClick={runDiag}>Faire le diagnostic de mon assistant</Button>}
        {diag && (
          <ul className="grid gap-2" aria-label="Résultat du diagnostic">
            {diag.map((st) => (
              <li key={st.id} className={`rounded-xl border p-3 ${st.ok === false ? "border-red-200 bg-red-50" : st.ok ? "border-emerald-200 bg-emerald-50" : "border-slate-200 bg-slate-50"}`}>
                <div className="flex items-start gap-2">
                  {st.ok === false ? <XCircle className="mt-0.5 shrink-0 text-red-600" size={20} /> : st.ok ? <CheckCircle2 className="mt-0.5 shrink-0 text-emerald-600" size={20} /> : <CircleDashed className="mt-0.5 shrink-0 text-slate-500" size={20} />}
                  <div className="min-w-0"><b className="block">{st.label}</b><span className="text-sm text-slate-700">{st.detail}</span>{st.fix && <span className="mt-1 block text-sm font-semibold text-slate-900">→ {st.fix}</span>}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <form onSubmit={save} noValidate className="space-y-4">
        <section className="card space-y-4"><h2 className="text-lg font-bold">Mon commerce</h2>
          <Field label="Nom du commerce" error={errors.business_name}>{(id, d) => <input id={id} aria-describedby={d} className="input" value={f.business_name} onChange={(e) => up("business_name", e.target.value)} />}</Field>
          <Field label="Type de commerce">{(id) => <select id={id} className="input" value={f.business_type} onChange={(e) => up("business_type", e.target.value)}><option value="">Choisir…</option>{[...new Set([...BUSINESS_TYPES, ...(f.business_type ? [f.business_type] : [])])].map((t) => <option key={t}>{t}</option>)}</select>}</Field>
          <Field label="Téléphone du commerce">{(id) => <input id={id} className="input" inputMode="tel" value={f.phone} onChange={(e) => up("phone", e.target.value)} placeholder="6 77 12 34 56" />}</Field>
          <Field label="Ville">{(id) => <input id={id} className="input" value={f.city} onChange={(e) => up("city", e.target.value)} />}</Field>
          <Field label="Adresse" hint="Quartier, repère connu… Votre assistant pourra la donner aux clients.">{(id, d) => <input id={id} aria-describedby={d} className="input" value={f.address} onChange={(e) => up("address", e.target.value)} />}</Field>
        </section>

        <section className="card space-y-4"><h2 className="text-lg font-bold">Paiement par Mobile Money</h2>
          <p className="text-sm text-slate-700">Vos clients vous paient directement. Ces informations leur sont communiquées par l'assistant.</p>
          <Field label="Numéro Mobile Money (MTN / Orange)">{(id) => <input id={id} className="input" inputMode="tel" value={f.momo_number} onChange={(e) => up("momo_number", e.target.value)} placeholder="6 77 12 34 56" />}</Field>
          <Field label="Lien de paiement (facultatif)" error={errors.payment_link}>{(id, d) => <input id={id} aria-describedby={d} className="input" inputMode="url" value={f.payment_link} onChange={(e) => up("payment_link", e.target.value)} placeholder="https://…" />}</Field>
          <Field label="Consignes de paiement (facultatif)" hint="Ex. « Envoyez le montant puis écrivez “payé” avec votre nom. »">{(id, d) => <textarea id={id} aria-describedby={d} className="input min-h-[80px] py-2" maxLength={500} value={f.payment_instructions} onChange={(e) => up("payment_instructions", e.target.value)} />}</Field>
        </section>

        {bot && <section className="card space-y-4"><h2 className="text-lg font-bold">Mon assistant</h2>
          <Field label="Nom de l'assistant">{(id) => <input id={id} className="input" value={f.bot_name} maxLength={60} onChange={(e) => up("bot_name", e.target.value)} />}</Field>
          <Field label="Message d'accueil" error={errors.welcome_message}>{(id, d) => <textarea id={id} aria-describedby={d} className="input min-h-[90px] py-2" maxLength={500} value={f.welcome_message} onChange={(e) => up("welcome_message", e.target.value)} />}</Field>
          <fieldset><legend className="label">Façon de parler</legend><div className="grid gap-2">{TONES.map((t) => (
            <label key={t.v} className={`flex min-h-[56px] cursor-pointer items-start gap-3 rounded-xl border-2 p-3 ${f.tone === t.v ? "border-brand-700 bg-brand-50" : "border-slate-200"}`}>
              <input type="radio" name="tone" className="mt-1 h-5 w-5 accent-[#1F5BFF]" checked={f.tone === t.v} onChange={() => up("tone", t.v)} /><span><b className="block">{t.label}</b><span className="text-sm text-slate-700">{t.example}</span></span></label>))}</div></fieldset>
        </section>}

        <section className="card space-y-3"><h2 className="text-lg font-bold">Ce que l'assistant peut faire</h2>
          {([["faq", "Répondre avec mes questions fréquentes", "Réponses que vous avez écrites."], ["catalog", "Présenter mon catalogue", "Prix, stock et disponibilité de vos articles."], ["ai", "Répondre aux autres questions avec l'IA", "Uniquement à partir de vos informations. Sinon, il vous passe la main."]] as const).map(([k, l, h]) => (
            <div key={k} className="flex items-center gap-3"><div className="min-w-0 flex-1"><b className="block">{l}</b><span className="text-sm text-slate-600">{h}</span></div><Toggle checked={f[k]} onChange={(v) => up(k, v)} label={l} /></div>))}
        </section>

        <div className="sticky bottom-20 z-10 bg-gradient-to-t from-slate-50 pt-2 md:bottom-0"><Button type="submit" loading={saving} className="btn-primary w-full">Enregistrer les paramètres</Button></div>
      </form>

      <section className="mt-6"><h2 className="mb-2 text-lg font-bold">Horaires d'ouverture</h2><OpeningHoursEditor /></section>
      <section className="mt-6 grid gap-2"><button className="btn-secondary" onClick={signOut}>Me déconnecter</button></section>
    </>
  );
}
