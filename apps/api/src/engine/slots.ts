/**
 * Calcul des créneaux libres (section 5.7) : horaires d'ouverture + durée du service + rendez-vous existants.
 * Hypothèse : UNE seule ressource par commerce (un rendez-vous à la fois). Fuseau : Cameroun (UTC+1).
 */
import type { OpeningHour } from "./types";
import { addDays, localToIso, localWeekday } from "./text";

const toMin = (t: string) => { const [h, m] = t.slice(0, 5).split(":").map(Number); return h * 60 + m; };
const pad = (n: number) => String(n).padStart(2, "0");
const minToHHMM = (m: number) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

export interface BusyInterval { startsAt: string; endsAt: string }

export interface SlotParams {
  date: string;                 // jour local YYYY-MM-DD
  hours: OpeningHour[];
  durationMin: number;
  bufferMin: number;
  busy: BusyInterval[];         // rendez-vous confirmés
  now: Date;
  stepMin?: number;             // pas de la grille (défaut 30)
  minLeadMin?: number;          // délai minimum avant le créneau (défaut 60)
}

export function hoursFor(date: string, hours: OpeningHour[]): OpeningHour | null {
  const wd = localWeekday(date);
  const row = hours.find((h) => h.weekday === wd);
  if (!row || row.isClosed || !row.opensAt || !row.closesAt) return null;
  return row;
}

export function computeSlots(p: SlotParams): string[] {
  const row = hoursFor(p.date, p.hours);
  if (!row) return [];
  const step = p.stepMin ?? 30;
  const lead = (p.minLeadMin ?? 60) * 60_000;
  const open = toMin(row.opensAt!), close = toMin(row.closesAt!);
  const busy = p.busy.map((b) => ({ s: Date.parse(b.startsAt) - p.bufferMin * 60_000, e: Date.parse(b.endsAt) + p.bufferMin * 60_000 }));
  const out: string[] = [];
  for (let m = open; m + p.durationMin <= close; m += step) {
    const startIso = localToIso(p.date, minToHHMM(m));
    const s = Date.parse(startIso), e = s + p.durationMin * 60_000;
    if (s < p.now.getTime() + lead) continue;
    if (busy.some((b) => s < b.e && e > b.s)) continue;
    out.push(startIso);
  }
  return out;
}

/** Prochains jours d'ouverture à partir de `fromDate` (inclus). */
export function nextOpenDates(hours: OpeningHour[], fromDate: string, count: number, maxScan = 21): string[] {
  const out: string[] = [];
  for (let i = 0; i < maxScan && out.length < count; i++) {
    const d = addDays(fromDate, i);
    if (hoursFor(d, hours)) out.push(d);
  }
  return out;
}

/** Choisit n créneaux bien répartis dans la journée (au lieu des n premiers). */
export function spreadSlots(slots: string[], n: number): string[] {
  if (slots.length <= n) return slots;
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(slots[Math.round((i * (slots.length - 1)) / (n - 1))]);
  return [...new Set(out)];
}

export function overlaps(a: BusyInterval, b: BusyInterval): boolean {
  return Date.parse(a.startsAt) < Date.parse(b.endsAt) && Date.parse(a.endsAt) > Date.parse(b.startsAt);
}
