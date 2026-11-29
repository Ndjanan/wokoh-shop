import { CheckCircle2, ImagePlus, PartyPopper } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { useToast } from "../components/toast";
import { Button, Field } from "../components/ui";
import { api, ApiClientError, errorMessage } from "../lib/api";
import { uploadItemImage } from "../lib/images";
import type { CatalogItem, OnboardingSteps } from "../lib/types";
import { BUSINESS_TYPES } from "./SettingsPage";
import { BRAND, BRAND_INITIAL } from "../lib/brand";

const STEPS = ["business", "payment", "product", "faq", "whatsapp", "activated"] as const;
type StepKey = (typeof STEPS)[number];
const FAQ_IDEAS = ["Quels sont vos horaires ?", "Où êtes-vous situés ?", "Livrez-vous ?", "Quels moyens de paiement acceptez-vous ?"];

/** Première étape non terminée (ou la dernière). */
const firstTodo = (s: OnboardingSteps | null): number => { if (!s) return 0; const i = STEPS.findIndex((k) => !s[k]); return i === -1 ? STEPS.length - 1 : i; };

export default function OnboardingPage() {
  const { me, refreshMe } = useAuth();
  const nav = useNavigate();
  const [step, setStep] = useState<number>(() => firstTodo(me?.onboarding.steps ?? null));
  const [celebrate, setCelebrate] = useState(false);
  if (!me) return null;
  if (me.onboarding.done && !celebrate) return <Navigate to="/" replace />;

  const goNext = async () => { await refreshMe(); setStep((s) => Math.min(s + 1, STEPS.length - 1)); };
  const key: StepKey = STEPS[step];
  const done = me.onboarding.steps;

  return (
    <main className="mx-auto min-h-screen max-w-lg px-4 pb-10 pt-6">
      <div className="mb-5 flex items-center gap-2"><span className="grid h-10 w-10 place-items-center rounded-xl bg-brand-700 text-xl font-extrabold text-white">{BRAND_INITIAL}</span><span className="text-2xl font-extrabold">{BRAND}</span></div>
      {celebrate ? <Finished /> : (
        <>
          <p className="font-semibold text-slate-700" aria-live="polite">Étape {step + 1} sur {STEPS.length}</p>
          <div className="mb-5 mt-1 h-3 overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuemin={1} aria-valuemax={STEPS.length} aria-valuenow={step + 1}>
            <div className="h-full rounded-full bg-brand-700 transition-all" style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} />
          </div>
          {key === "business" && <BusinessStep onDone={goNext} />}
          {key === "payment" && <PaymentStep alreadyDone={!!done?.payment} onDone={goNext} />}
          {key === "product" && <ProductStep alreadyDone={!!done?.product} onDone={goNext} />}
          {key === "faq" && <FaqStep alreadyDone={!!done?.faq} onDone={goNext} />}
          {key === "whatsapp" && <WhatsappStep alreadyDone={!!done?.whatsapp} onDone={goNext} />}
          {key === "activated" && <ActivateStep done={done} goTo={(k) => setStep(STEPS.indexOf(k))} onActivated={async () => { setCelebrate(true); await refreshMe(); }} /* d'abord l'écran de félicitations : refreshMe marque le parcours « terminé » et déclencherait sinon la redirection */ />}
          <div className="mt-5 flex justify-between">
            {step > 0 ? <button className="btn-ghost" onClick={() => setStep(step - 1)}>← Retour</button> : <span />}
            {step > 0 && step < STEPS.length - 1 && <button className="btn-ghost" onClick={() => setStep(step + 1)}>Passer cette étape →</button>}
          </div>
          {me.business && <p className="mt-4 text-center"><button className="btn-ghost text-slate-700 underline" onClick={() => nav("/")}>Terminer plus tard</button></p>}
        </>
      )}
    </main>
  );

  function Finished() {
    return (
      <div className="card space-y-3 text-center">
        <PartyPopper className="mx-auto text-brand-700" size={44} />
        <h1 className="text-2xl font-extrabold">Votre assistant est prêt !</h1>
        <p className="text-slate-700">Il répond maintenant à vos clients sur WhatsApp. Vous gardez la main : vous êtes prévenu quand un client a besoin de vous.</p>
        <Link to="/" replace className="btn-primary w-full">Aller à mon accueil</Link>
      </div>
    );
  }
}

// ---------- 1. Nom du commerce ----------
function BusinessStep({ onDone }: { onDone: () => Promise<void> }) {
  const { me } = useAuth();
  const toast = useToast();
  const [name, setName] = useState(me?.business?.business_name ?? "");
  const [type, setType] = useState(me?.business?.business_type ?? "");
  const [city, setCity] = useState(me?.business?.city ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim().length < 2) { setError("Entrez le nom de votre commerce."); return; }
    setError(null); setBusy(true);
    try {
      if (me?.business) await api.patch("/settings", { business: { business_name: name.trim(), business_type: type, city } });
      else await api.post("/register", { business_name: name.trim(), business_type: type, city });
      await onDone();
    } catch (err) { toast(errorMessage(err), "error"); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <h1 className="text-2xl font-extrabold">Comment s'appelle votre commerce ?</h1>
      <p className="text-slate-700">Bienvenue ! En quelques minutes, votre assistant WhatsApp sera prêt.</p>
      <div className="card space-y-4">
        <Field label="Nom du commerce" error={error}>{(id, d) => <input id={id} aria-describedby={d} className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex. Boutique Élégance" />}</Field>
        <Field label="Type de commerce">{(id) => <select id={id} className="input" value={type} onChange={(e) => setType(e.target.value)}><option value="">Choisir…</option>{BUSINESS_TYPES.map((t) => <option key={t}>{t}</option>)}</select>}</Field>
        <Field label="Ville">{(id) => <input id={id} className="input" value={city} onChange={(e) => setCity(e.target.value)} placeholder="Ex. Yaoundé" />}</Field>
      </div>
      <Button type="submit" loading={busy} className="btn-primary w-full">Continuer</Button>
    </form>
  );
}

// ---------- 2. Paiement Mobile Money ----------
function PaymentStep({ alreadyDone, onDone }: { alreadyDone: boolean; onDone: () => Promise<void> }) {
  const { me } = useAuth();
  const toast = useToast();
  const [momo, setMomo] = useState(me?.business?.momo_number ?? "");
  const [instr, setInstr] = useState(me?.business?.payment_instructions ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!momo.trim()) { setError("Entrez le numéro sur lequel vos clients vous paient."); return; }
    setError(null); setBusy(true);
    try { await api.patch("/settings", { business: { momo_number: momo, payment_instructions: instr } }); await onDone(); }
    catch (err) { toast(errorMessage(err), "error"); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <h1 className="text-2xl font-extrabold">Comment vos clients vous paient-ils ?</h1>
      <p className="text-slate-700">Vos clients vous paient directement par Mobile Money. Votre assistant leur donnera ce numéro.</p>
      <div className="card space-y-4">
        <Field label="Numéro Mobile Money (MTN ou Orange)" error={error}>{(id, d) => <input id={id} aria-describedby={d} className="input" inputMode="tel" value={momo} onChange={(e) => setMomo(e.target.value)} placeholder="6 77 12 34 56" />}</Field>
        <Field label="Consignes (facultatif)" hint="Ex. « Envoyez le montant puis écrivez “payé”. »">{(id, d) => <textarea id={id} aria-describedby={d} className="input min-h-[80px] py-2" maxLength={500} value={instr} onChange={(e) => setInstr(e.target.value)} />}</Field>
      </div>
      {alreadyDone && <p className="flex items-center gap-1 text-emerald-700"><CheckCircle2 size={18} /> Déjà enregistré</p>}
      <Button type="submit" loading={busy} className="btn-primary w-full">Continuer</Button>
    </form>
  );
}

// ---------- 3. Premier produit ----------
function ProductStep({ alreadyDone, onDone }: { alreadyDone: boolean; onDone: () => Promise<void> }) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [errors, setErrors] = useState<{ name?: string; price?: string }>({});
  const [busy, setBusy] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const er: typeof errors = {};
    if (!name.trim()) er.name = "Donnez un nom à votre article.";
    if (!/^\d+$/.test(price.trim())) er.price = "Entrez le prix en FCFA, en chiffres (par exemple 5000).";
    setErrors(er);
    if (Object.keys(er).length) return;
    setBusy("Enregistrement…");
    try {
      const item = await api.post<CatalogItem>("/catalog", { kind: "product", name: name.trim(), price_xaf: Number(price) });
      if (photo) {
        setBusy("Envoi de la photo…");
        try { await uploadItemImage(item.id, photo); } catch (err) { toast(`Article ajouté, mais la photo n'a pas pu être envoyée. ${err instanceof ApiClientError ? err.message : ""} Vous pourrez la rajouter dans le catalogue.`, "error"); }
      }
      await onDone();
    } catch (err) { toast(errorMessage(err), "error"); } finally { setBusy(null); }
  }
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <h1 className="text-2xl font-extrabold">Ajoutez votre premier article</h1>
      <p className="text-slate-700">Un produit ou un service que vos clients demandent souvent. Vous en ajouterez d'autres ensuite dans « Catalogue ».</p>
      {alreadyDone && <p className="flex items-center gap-1 text-emerald-700"><CheckCircle2 size={18} /> Vous avez déjà un article. Vous pouvez passer cette étape.</p>}
      <div className="card space-y-4">
        <Field label="Nom de l'article" error={errors.name}>{(id, d) => <input id={id} aria-describedby={d} className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex. Robe en pagne" />}</Field>
        <Field label="Prix (FCFA)" error={errors.price}>{(id, d) => <input id={id} aria-describedby={d} className="input" inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/\s/g, ""))} placeholder="5000" />}</Field>
        <div>
          <input ref={fileRef} type="file" accept="image/*" hidden data-testid="onboarding-photo" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
          <button type="button" className="btn-secondary w-full" onClick={() => fileRef.current?.click()}><ImagePlus size={20} />{photo ? `Photo : ${photo.name}` : "Ajouter une photo (facultatif)"}</button>
        </div>
      </div>
      <Button type="submit" loading={!!busy} className="btn-primary w-full">{busy ?? "Ajouter et continuer"}</Button>
    </form>
  );
}

// ---------- 4. Première question fréquente ----------
function FaqStep({ alreadyDone, onDone }: { alreadyDone: boolean; onDone: () => Promise<void> }) {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [a, setA] = useState("");
  const [errors, setErrors] = useState<{ q?: string; a?: string }>({});
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const er: typeof errors = {};
    if (q.trim().length < 3) er.q = "Écrivez la question d'un client.";
    if (!a.trim()) er.a = "Écrivez la réponse de votre assistant.";
    setErrors(er);
    if (Object.keys(er).length) return;
    setBusy(true);
    try { await api.post("/faqs", { question: q.trim(), answer: a.trim() }); await onDone(); }
    catch (err) { toast(errorMessage(err), "error"); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <h1 className="text-2xl font-extrabold">Une question que vos clients posent souvent</h1>
      <p className="text-slate-700">Votre assistant répondra exactement ce que vous écrivez. Touchez une idée, ou écrivez la vôtre.</p>
      {alreadyDone && <p className="flex items-center gap-1 text-emerald-700"><CheckCircle2 size={18} /> Vous avez déjà une question. Vous pouvez passer cette étape.</p>}
      <div className="flex flex-wrap gap-2">{FAQ_IDEAS.map((i) => <button key={i} type="button" className="inline-flex min-h-[44px] items-center rounded-full border border-brand-200 bg-brand-50 px-4 text-sm font-semibold text-brand-800" onClick={() => setQ(i)}>{i}</button>)}</div>
      <div className="card space-y-4">
        <Field label="Question d'un client" error={errors.q}>{(id, d) => <input id={id} aria-describedby={d} className="input" value={q} onChange={(e) => setQ(e.target.value)} />}</Field>
        <Field label="Votre réponse" error={errors.a}>{(id, d) => <textarea id={id} aria-describedby={d} className="input min-h-[96px] py-2" value={a} onChange={(e) => setA(e.target.value)} />}</Field>
      </div>
      <Button type="submit" loading={busy} className="btn-primary w-full">Ajouter et continuer</Button>
    </form>
  );
}

// ---------- 5. Connexion WhatsApp ----------
function WhatsappStep({ alreadyDone, onDone }: { alreadyDone: boolean; onDone: () => Promise<void> }) {
  const toast = useToast();
  const [connecting, setConnecting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [notYet, setNotYet] = useState(false);

  async function connect() {
    setConnecting(true);
    try { const { url } = await api.post<{ url: string }>("/whatsapp/connect"); window.location.assign(url); }
    catch (err) { toast(errorMessage(err), "error"); setConnecting(false); }
  }
  async function check() {
    setChecking(true); setNotYet(false);
    try { const s = await api.get<{ connected: boolean }>("/whatsapp/status"); if (s.connected) await onDone(); else setNotYet(true); }
    catch (err) { toast(errorMessage(err), "error"); } finally { setChecking(false); }
  }
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-extrabold">Connectez votre WhatsApp</h1>
      <p className="text-slate-700">Connectez le numéro WhatsApp Business de votre commerce. Vous serez dirigé vers WhatsApp pour autoriser la connexion, puis vous reviendrez ici.</p>
      {alreadyDone ? (
        <div className="card flex items-center gap-2 text-emerald-800"><CheckCircle2 /> <b>Votre WhatsApp est connecté.</b></div>
      ) : (
        <div className="card space-y-3">
          <Button className="btn-primary w-full" loading={connecting} onClick={connect}>Connecter mon WhatsApp</Button>
          <Button className="btn-secondary w-full" loading={checking} onClick={check}>J'ai terminé la connexion</Button>
          {notYet && <p role="status" className="rounded-xl bg-amber-50 p-3 text-amber-900">La connexion n'est pas encore terminée. Finissez les étapes dans WhatsApp, puis réessayez.</p>}
          <p className="text-sm text-slate-600">Vous ne pouvez pas le faire maintenant ? Passez cette étape : vous pourrez connecter WhatsApp plus tard dans « Paramètres ».</p>
        </div>
      )}
      {alreadyDone && <Button className="btn-primary w-full" onClick={() => void onDone()}>Continuer</Button>}
    </div>
  );
}

// ---------- 6. Activation ----------
function ActivateStep({ done, goTo, onActivated }: { done: OnboardingSteps | null; goTo: (k: StepKey) => void; onActivated: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ code: string; message: string } | null>(null);
  const rows: [StepKey, string][] = [["business", "Mon commerce"], ["payment", "Paiement Mobile Money"], ["product", "Premier article"], ["faq", "Première question"], ["whatsapp", "WhatsApp connecté"]];

  async function activate() {
    setBusy(true); setProblem(null);
    try { await api.patch("/bot/enabled", { enabled: true }); await onActivated(); }
    catch (err) { setProblem({ code: err instanceof ApiClientError ? err.code : "erreur", message: errorMessage(err) }); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-extrabold">Tout est prêt ? Activez votre assistant</h1>
      <ul className="card divide-y divide-slate-100">{rows.map(([k, l]) => (
        <li key={k} className="flex items-center gap-3 py-2.5">{done?.[k] ? <CheckCircle2 className="text-emerald-600" /> : <span className="h-6 w-6 rounded-full border-2 border-slate-300" />}<span className="flex-1">{l}</span>
          {!done?.[k] && <button className="font-semibold text-brand-800 underline" onClick={() => goTo(k)}>Compléter</button>}</li>))}</ul>
      {problem && (
        <div role="alert" className="space-y-2 rounded-2xl border border-red-200 bg-red-50 p-4 text-red-900"><p className="font-semibold">{problem.message}</p>
          {problem.code === "whatsapp_non_connecte" && <button className="btn-secondary w-full" onClick={() => goTo("whatsapp")}>Connecter WhatsApp</button>}</div>)}
      <Button className="btn-success w-full" loading={busy} onClick={activate}>Activer mon assistant</Button>
    </div>
  );
}
