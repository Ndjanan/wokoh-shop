import { useState, type FormEvent } from "react";
import { Navigate } from "react-router-dom";
import { Button, Field } from "../components/ui";
import { authPhoneEnabled, supabase } from "../lib/supabase";
import { useAuth } from "./AuthProvider";
import { BRAND, BRAND_INITIAL } from "../lib/brand";

type Mode = "email" | "phone";

/** Convertit un numéro saisi à la camerounaise en +237… (même règle que l'API). */
export function normalizePhone(input: string): string | null {
  const s = input.replace(/[\s.\-()]/g, "");
  if (/^6\d{8}$/.test(s)) return `+237${s}`;
  if (/^237\d{9}$/.test(s)) return `+${s}`;
  return /^\+\d{8,15}$/.test(s) ? s : null;
}

const friendly = (m: string) =>
  /rate limit|too many/i.test(m) ? "Trop de tentatives. Patientez une minute puis réessayez."
  : /expired|invalid|token/i.test(m) ? "Ce code est incorrect ou a expiré. Demandez-en un nouveau."
  : "Connexion impossible pour le moment. Réessayez dans un instant.";

export default function LoginPage() {
  const { session, loading } = useAuth();
  const [mode, setMode] = useState<Mode>("email");
  const [identifier, setIdentifier] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!loading && session) return <Navigate to="/" replace />;

  const target = mode === "email" ? identifier.trim().toLowerCase() : normalizePhone(identifier);

  async function sendCode(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!target || (mode === "email" && !/^\S+@\S+\.\S+$/.test(target))) { setError(mode === "email" ? "Entrez une adresse e-mail valide." : "Entrez un numéro valide, par exemple 6 77 12 34 56."); return; }
    setBusy(true);
    const { error: err } = await supabase.auth.signInWithOtp(mode === "email" ? { email: target } : { phone: target });
    setBusy(false);
    if (err) setError(friendly(err.message)); else setSent(true);
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!/^\d{6,8}$/.test(code.trim())) { setError("Entrez le code reçu (des chiffres uniquement)."); return; }
    setBusy(true);
    const { error: err } = await supabase.auth.verifyOtp(mode === "email" ? { email: target!, token: code.trim(), type: "email" } : { phone: target!, token: code.trim(), type: "sms" });
    setBusy(false);
    if (err) setError(friendly(err.message)); // en cas de succès, onAuthStateChange redirige tout seul
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-5 py-10">
      <div className="mb-6 flex items-center gap-3"><span className="grid h-12 w-12 place-items-center rounded-2xl bg-brand-700 text-2xl font-extrabold text-white">{BRAND_INITIAL}</span><span className="text-3xl font-extrabold">{BRAND}</span></div>
      <h1 className="text-2xl font-extrabold">Connexion à votre espace</h1>
      <p className="mt-1 text-slate-600">Votre commerce, toujours disponible sur WhatsApp.</p>

      {authPhoneEnabled && !sent && (
        <div className="mt-5 grid grid-cols-2 gap-2" role="tablist">
          {(["email", "phone"] as const).map((m) => (
            <button key={m} role="tab" aria-selected={mode === m} onClick={() => { setMode(m); setIdentifier(""); setError(null); }}
              className={`min-h-[44px] rounded-xl border font-semibold ${mode === m ? "border-brand-700 bg-brand-50 text-brand-800" : "border-slate-300 bg-white"}`}>{m === "email" ? "E-mail" : "Téléphone"}</button>
          ))}
        </div>
      )}

      {!sent ? (
        <form onSubmit={sendCode} className="card mt-5 space-y-4" noValidate>
          <Field label={mode === "email" ? "Votre adresse e-mail" : "Votre numéro de téléphone"} hint="Nous vous envoyons un code à usage unique : pas de mot de passe à retenir." error={error}>
            {(id, d) => <input id={id} aria-describedby={d} className="input" autoComplete={mode === "email" ? "email" : "tel"} inputMode={mode === "email" ? "email" : "tel"} value={identifier} onChange={(e) => setIdentifier(e.target.value)} placeholder={mode === "email" ? "vous@exemple.com" : "6 77 12 34 56"} />}
          </Field>
          <Button type="submit" loading={busy} className="btn-primary w-full">Recevoir mon code</Button>
        </form>
      ) : (
        <form onSubmit={verify} className="card mt-5 space-y-4" noValidate>
          <p className="text-slate-700">Un code a été envoyé à <b>{identifier}</b>. Saisissez-le ci-dessous.</p>
          <Field label="Code reçu" error={error}>
            {(id, d) => <input id={id} aria-describedby={d} className="input text-center text-2xl tracking-[0.4em]" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={code} onChange={(e) => setCode(e.target.value)} />}
          </Field>
          <Button type="submit" loading={busy} className="btn-primary w-full">Me connecter</Button>
          <button type="button" className="btn-ghost w-full" onClick={() => { setSent(false); setCode(""); setError(null); }}>Changer d'adresse ou de numéro</button>
        </form>
      )}
    </main>
  );
}
