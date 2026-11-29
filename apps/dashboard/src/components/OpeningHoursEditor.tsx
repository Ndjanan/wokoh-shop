import { useEffect, useState } from "react";
import { api, errorMessage } from "../lib/api";
import type { HoursDay } from "../lib/types";
import { useAsync } from "../lib/useAsync";
import { useToast } from "./toast";
import { Button, ErrorBox, Spinner, Toggle } from "./ui";

// weekday : 0 = dimanche … 6 = samedi (convention de l'API) ; affichage en commençant par lundi.
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const NAMES = ["Dimanche", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"];

export function validateHours(days: HoursDay[]): string | null {
  for (const d of days) if (!d.is_closed && (!d.opens_at || !d.closes_at || d.opens_at >= d.closes_at)) return `${NAMES[d.weekday]} : l'heure d'ouverture doit être avant l'heure de fermeture.`;
  return null;
}

export default function OpeningHoursEditor() {
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => api.getPage<HoursDay[]>("/opening-hours"), []);
  const [days, setDays] = useState<HoursDay[]>([]);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { if (data) setDays(data.data); }, [data]);

  const set = (wd: number, patch: Partial<HoursDay>) => setDays((ds) => ds.map((d) => (d.weekday === wd ? { ...d, ...patch } : d)));

  async function save() {
    const p = validateHours(days); setProblem(p);
    if (p) return;
    setSaving(true);
    try { await api.put("/opening-hours", { hours: days }); toast("Horaires enregistrés."); reload(); } catch (e) { toast(errorMessage(e), "error"); } finally { setSaving(false); }
  }

  if (loading) return <Spinner />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  return (
    <div className="space-y-3">
      {data?.meta?.is_default === true && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Ces horaires sont proposés par défaut. Ajustez-les puis enregistrez.</p>}
      {ORDER.map((wd) => {
        const d = days.find((x) => x.weekday === wd); if (!d) return null;
        return (
          <div key={wd} className="card flex flex-wrap items-center gap-3">
            <b className="w-24">{NAMES[wd]}</b>
            <Toggle checked={!d.is_closed} onChange={(open) => set(wd, open ? { is_closed: false, opens_at: d.opens_at ?? "08:00", closes_at: d.closes_at ?? "18:00" } : { is_closed: true })} label={`${NAMES[wd]} ouvert`} />
            {d.is_closed ? <span className="text-slate-600">Fermé</span> : (
              <div className="flex items-center gap-2">
                <input type="time" className="input w-[7.5rem]" aria-label={`${NAMES[wd]} : ouverture`} value={d.opens_at ?? ""} onChange={(e) => set(wd, { opens_at: e.target.value })} />
                <span>à</span>
                <input type="time" className="input w-[7.5rem]" aria-label={`${NAMES[wd]} : fermeture`} value={d.closes_at ?? ""} onChange={(e) => set(wd, { closes_at: e.target.value })} />
              </div>)}
          </div>);
      })}
      {problem && <p role="alert" className="font-medium text-red-700">{problem}</p>}
      <Button className="btn-primary w-full" loading={saving} onClick={save}>Enregistrer les horaires</Button>
    </div>
  );
}
