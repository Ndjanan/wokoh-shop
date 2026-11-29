import { Loader2 } from "lucide-react";
import { useId, type ButtonHTMLAttributes, type ReactNode } from "react";

export function Spinner({ label = "Chargement…" }: { label?: string }) {
  return <div role="status" className="flex items-center justify-center gap-2 py-10 text-slate-600"><Loader2 className="animate-spin" size={22} /><span>{label}</span></div>;
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-4 text-red-800">
      <p className="font-medium">{message}</p>
      {onRetry && <button className="btn-secondary btn-sm mt-3" onClick={onRetry}>Réessayer</button>}
    </div>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center">
      {icon && <div className="mb-3 grid h-14 w-14 place-items-center rounded-2xl bg-brand-50 text-brand-700">{icon}</div>}
      <h2 className="text-lg font-bold">{title}</h2>
      {children && <p className="mt-1 max-w-sm text-slate-600">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <div className="mb-4 flex items-start justify-between gap-3">
      <div className="min-w-0"><h1 className="text-2xl font-extrabold tracking-tight">{title}</h1>{subtitle && <p className="mt-0.5 text-slate-600">{subtitle}</p>}</div>
      {action}
    </div>
  );
}

export function Button({ loading, children, className = "btn-primary", disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { loading?: boolean }) {
  return (
    <button {...rest} className={className} disabled={disabled || loading} aria-busy={loading || undefined}>
      {loading && <Loader2 className="animate-spin" size={18} />}{children}
    </button>
  );
}

/** Champ de formulaire : étiquette liée, aide et erreur lues par les lecteurs d'écran. */
export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: (id: string, describedBy?: string) => ReactNode }) {
  const id = useId();
  const dId = `${id}-d`;
  return (
    <div>
      <label htmlFor={id} className="label">{label}</label>
      {children(id, error || hint ? dId : undefined)}
      {error ? <p id={dId} className="mt-1 text-sm font-medium text-red-700">{error}</p> : hint ? <p id={dId} className="hint">{hint}</p> : null}
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className="relative inline-flex h-11 w-16 shrink-0 items-center justify-center disabled:opacity-60">
      <span className={`relative block h-8 w-14 rounded-full transition ${checked ? "bg-emerald-600" : "bg-slate-300"}`}>
        <span className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${checked ? "left-7" : "left-1"}`} />
      </span>
    </button>
  );
}

export function Badge({ tone, children }: { tone: "green" | "orange" | "blue" | "red" | "gray"; children: ReactNode }) {
  const c = { green: "bg-emerald-100 text-emerald-800", orange: "bg-brand-100 text-brand-800", blue: "bg-sky-100 text-sky-800", red: "bg-red-100 text-red-800", gray: "bg-slate-100 text-slate-700" }[tone];
  return <span className={`badge ${c}`}>{children}</span>;
}

export function ConfirmDialog({ open, title, children, confirmLabel, cancelLabel = "Non, annuler", danger, loading, onConfirm, onCancel }: {
  open: boolean; title: string; children?: ReactNode; confirmLabel: string; cancelLabel?: string; danger?: boolean; loading?: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl">
        <h2 className="text-lg font-bold">{title}</h2>
        {children && <div className="mt-2 text-slate-700">{children}</div>}
        <div className="mt-5 grid gap-2">
          <Button className={danger ? "btn-danger" : "btn-success"} loading={loading} onClick={onConfirm}>{confirmLabel}</Button>
          <button className="btn-secondary" onClick={onCancel} disabled={loading}>{cancelLabel}</button>
        </div>
      </div>
    </div>
  );
}
