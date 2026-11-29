const TZ = "Africa/Douala"; // UTC+1 toute l'année

/** 7500 -> « 7 500 FCFA » */
export const formatXaf = (n: number) => `${new Intl.NumberFormat("fr-FR").format(Math.round(n))} FCFA`;

const dtf = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, ...opts });
export const fmtDateTime = (iso: string) => dtf({ day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
export const fmtTime = (iso: string) => dtf({ hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
export const fmtDayLong = (d: Date) => dtf({ weekday: "long", day: "numeric", month: "long" }).format(d);
export const fmtDayShort = (d: Date) => dtf({ weekday: "short" }).format(d).replace(".", "");
export const fmtDayNumber = (d: Date) => dtf({ day: "numeric" }).format(d);

/** « il y a 5 min », « il y a 3 h », « hier », sinon la date. */
export function timeAgo(iso: string | null, now = Date.now()): string {
  if (!iso) return "";
  const diff = Math.max(0, now - new Date(iso).getTime());
  const min = Math.floor(diff / 60_000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? "hier" : d < 7 ? `il y a ${d} j` : dtf({ day: "numeric", month: "short" }).format(new Date(iso));
}

/** +237677123456 -> « +237 677 12 34 56 » */
export function phoneDisplay(p: string | null | undefined): string {
  if (!p) return "";
  const m = /^\+237(\d)(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(p);
  return m ? `+237 ${m[1]}${m[2]} ${m[3]} ${m[4]} ${m[5]}` : p;
}

// ---------- Jours (fuseau du Cameroun) ----------
const parts = (d: Date) => {
  const p = Object.fromEntries(dtf({ year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day) };
};
/** Minuit (heure du Cameroun) du jour contenant `d`, en instant UTC. */
export function startOfDayWat(d: Date): Date {
  const { y, m, d: day } = parts(d);
  return new Date(Date.UTC(y, m - 1, day) - 3_600_000);
}
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
/** Lundi (minuit WAT) de la semaine contenant `d`. */
export function startOfWeekWat(d: Date): Date {
  const day = startOfDayWat(d);
  const dow = new Date(day.getTime() + 3_600_000).getUTCDay(); // 0 = dimanche
  return addDays(day, -((dow + 6) % 7));
}
export const sameDayWat = (a: Date, b: Date) => startOfDayWat(a).getTime() === startOfDayWat(b).getTime();
