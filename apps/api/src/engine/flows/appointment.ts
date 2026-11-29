/** Parcours rendez-vous (5.7) : créneaux libres → confirmation → annulation / report. */
import { sendText, type Ctx } from "../outbox";
import { computeSlots, nextOpenDates, overlaps, spreadSlots } from "../slots";
import { addDays, formatDateFr, formatDateTimeFr, formatXaf, isNo, isYes, isoToLocalHHMM, localDateString, localToIso, localWeekday, normalize } from "../text";
import { SlotTakenError, type AppointmentRow, type ServiceRow } from "../types";
import { biz, pickNumber, tone } from "./info";

const Y = (c: Ctx, vous: string, tu: string) => (tone(c) === "decontracte" ? tu : vous);

async function activeServices(c: Ctx): Promise<ServiceRow[]> {
  return (await c.data.services()).filter((s) => s.isActive);
}

export function cancelAppointmentFlow(c: Ctx) {
  c.state.flow = "idle"; c.state.appointment = undefined; c.state.cancelChoices = undefined;
}

export async function startAppointment(c: Ctx, opts: { rescheduleOf?: string; serviceId?: string } = {}) {
  const services = await activeServices(c);
  const hours = await c.data.hours();
  if (!services.length || !hours.length) {
    await sendText(c, Y(c, `Je ne peux pas encore réserver de rendez-vous ici. Écrivez « commerçant » pour convenir d'un horaire avec ${biz(c)}.`, `Je ne peux pas encore réserver de rendez-vous ici. Écris « commerçant » pour convenir d'un horaire avec ${biz(c)}.`));
    return;
  }
  c.state.flow = "appointment";
  const serviceId = opts.serviceId ?? (services.length === 1 ? services[0].id : undefined);
  c.state.appointment = { step: serviceId ? "date" : "service", serviceId, rescheduleOf: opts.rescheduleOf };
  await promptAppointment(c);
}

async function proposeDates(c: Ctx): Promise<string[]> {
  const hours = await c.data.hours();
  const today = localDateString(c.now);
  return nextOpenDates(hours, today, 5);
}

export async function promptAppointment(c: Ctx) {
  const a = c.state.appointment;
  if (!a) return;
  const services = await activeServices(c);
  switch (a.step) {
    case "service":
      await sendText(c, `${Y(c, "Quel service souhaitez-vous ?", "Quel service tu veux ?")}\n${services.map((s, i) => `${i + 1}. ${s.item.name} — ${formatXaf(s.item.priceXaf)} (${s.durationMinutes} min)`).join("\n")}`);
      return;
    case "date": {
      const dates = await proposeDates(c);
      a.dates = dates;
      if (!dates.length) { cancelAppointmentFlow(c); await sendText(c, `Aucun jour d'ouverture trouvé. Écrivez « commerçant » pour contacter ${biz(c)}.`); return; }
      await sendText(c, `${Y(c, "Quel jour vous conviendrait ?", "Quel jour ça t'arrange ?")}\n${dates.map((d, i) => `${i + 1}. ${formatDateFr(d)}${d === localDateString(c.now) ? " (aujourd'hui)" : ""}`).join("\n")}\n${Y(c, "Répondez par un numéro, ou écrivez un jour (ex. « demain », « lundi »).", "Réponds avec un numéro, ou écris un jour (ex. « demain », « lundi »).")}`);
      return;
    }
    case "slot": await showSlots(c); return;
    case "confirm": {
      const s = services.find((x) => x.id === a.serviceId);
      await sendText(c, `📅 ${s?.item.name ?? "Rendez-vous"} — ${formatDateTimeFr(a.startsAt!)}.\n${Y(c, "Je confirme la réservation ? (oui / non)", "Je confirme la réservation ? (oui / non)")}`);
      return;
    }
  }
}

async function freeSlotsFor(c: Ctx, date: string, service: ServiceRow): Promise<string[]> {
  const from = localToIso(date, "00:00"), to = localToIso(addDays(date, 1), "00:00");
  const busy = await c.deps.store.listAppointmentsBetween(c.bot.business.id, from, to);
  return computeSlots({ date, hours: await c.data.hours(), durationMin: service.durationMinutes, bufferMin: service.bufferMinutes, busy, now: c.now });
}

async function showSlots(c: Ctx) {
  const a = c.state.appointment!;
  const service = (await activeServices(c)).find((s) => s.id === a.serviceId);
  if (!service || !a.date) { a.step = "service"; await promptAppointment(c); return; }
  const free = await freeSlotsFor(c, a.date, service);
  if (!free.length) {
    await sendText(c, Y(c, `Il n'y a plus de créneau libre ${formatDateFr(a.date)}. Choisissons un autre jour.`, `Il n'y a plus de créneau libre ${formatDateFr(a.date)}. On choisit un autre jour.`));
    a.step = "date"; a.date = undefined; await promptAppointment(c); return;
  }
  const shown = spreadSlots(free, 6);
  a.slots = shown;
  await sendText(c, `${formatDateFr(a.date)} — ${Y(c, "créneaux disponibles :", "créneaux dispo :")}\n${shown.map((s, i) => `${i + 1}. ${isoToLocalHHMM(s)}`).join("\n")}\n${Y(c, "Répondez par un numéro ou une heure (ex. 14h30).", "Réponds avec un numéro ou une heure (ex. 14h30).")}`);
}

/** « demain », « lundi », « 20/11 », « 20 novembre », ou numéro de la liste. */
export function parseDateChoice(text: string, today: string, proposed: string[]): string | null {
  const n = normalize(text);
  const idx = pickNumber(n, proposed.length);
  if (idx !== null) return proposed[idx];
  if (/\bapres[- ]?demain\b/.test(n)) return addDays(today, 2);
  if (/\bdemain\b/.test(n)) return addDays(today, 1);
  if (/\b(aujourd'?hui|ce jour|today)\b/.test(n)) return today;
  const days = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
  const di = days.findIndex((d) => n.includes(d));
  if (di >= 0) { for (let i = 0; i < 8; i++) { const d = addDays(today, i); if (localWeekday(d) === di && (i > 0 || true)) return d; } }
  const m = n.match(/\b(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?\b/);
  if (m) {
    const year = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : +today.slice(0, 4);
    let d = `${year}-${String(+m[2]).padStart(2, "0")}-${String(+m[1]).padStart(2, "0")}`;
    if (!m[3] && d < today) d = `${year + 1}${d.slice(4)}`;
    return Number.isNaN(Date.parse(d)) ? null : d;
  }
  const months = ["janvier", "fevrier", "mars", "avril", "mai", "juin", "juillet", "aout", "septembre", "octobre", "novembre", "decembre"];
  const mm = n.match(/\b(\d{1,2})\s+(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)\b/);
  if (mm) {
    const year = +today.slice(0, 4);
    let d = `${year}-${String(months.indexOf(mm[2]) + 1).padStart(2, "0")}-${String(+mm[1]).padStart(2, "0")}`;
    if (d < today) d = `${year + 1}${d.slice(4)}`;
    return d;
  }
  return null;
}

export function parseTimeChoice(text: string): string | null {
  const m = normalize(text).match(/\b(\d{1,2})\s*(?:h|:)\s*(\d{2})?\b/);
  if (!m) return null;
  const h = +m[1], mi = m[2] ? +m[2] : 0;
  return h < 24 && mi < 60 ? `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}` : null;
}

export async function handleAppointmentStep(c: Ctx, text: string) {
  const a = c.state.appointment;
  if (!a) { c.state.flow = "idle"; return; }
  const n = normalize(text);
  if (/^(annule|annuler|laisse tomber|cancel|stop)\b/.test(n)) {
    cancelAppointmentFlow(c);
    await sendText(c, Y(c, "D'accord, c'est annulé. Écrivez « menu » si besoin.", "D'accord, c'est annulé. Écris « menu » si besoin."));
    return;
  }
  const services = await activeServices(c);
  switch (a.step) {
    case "service": {
      const idx = pickNumber(text, services.length);
      const s = idx !== null ? services[idx] : services.find((x) => normalize(x.item.name).split(" ").some((w) => w.length > 2 && n.includes(w)));
      if (!s) { await promptAppointment(c); return; }
      a.serviceId = s.id; a.step = "date"; await promptAppointment(c); return;
    }
    case "date": {
      const today = localDateString(c.now);
      const d = parseDateChoice(text, today, a.dates ?? []);
      if (!d || d < today) { await promptAppointment(c); return; }
      const hours = await c.data.hours();
      if (!hours.some((h) => h.weekday === localWeekday(d) && !h.isClosed && h.opensAt)) {
        await sendText(c, Y(c, `Le commerce est fermé ${formatDateFr(d)}. Choisissez un autre jour.`, `C'est fermé ${formatDateFr(d)}. Choisis un autre jour.`));
        await promptAppointment(c); return;
      }
      a.date = d; a.step = "slot"; await showSlots(c); return;
    }
    case "slot": {
      const service = services.find((s) => s.id === a.serviceId);
      if (!service || !a.date) { a.step = "service"; await promptAppointment(c); return; }
      const free = await freeSlotsFor(c, a.date, service);
      let chosen: string | undefined;
      const idx = pickNumber(text, (a.slots ?? []).length);
      if (idx !== null) chosen = (a.slots ?? [])[idx];
      else { const t = parseTimeChoice(text); if (t) chosen = free.find((s) => s === localToIso(a.date!, t)); }
      if (!chosen || !free.includes(chosen)) {
        await sendText(c, Y(c, "Ce créneau n'est pas disponible. Voici ceux qui restent :", "Ce créneau n'est pas dispo. Voilà ceux qui restent :"));
        await showSlots(c); return;
      }
      a.startsAt = chosen; a.step = "confirm"; await promptAppointment(c); return;
    }
    case "confirm": {
      if (isNo(text)) { a.step = "date"; a.date = undefined; a.startsAt = undefined; await sendText(c, "Pas de souci, choisissons un autre moment."); await promptAppointment(c); return; }
      if (!isYes(text)) { await promptAppointment(c); return; }
      const service = services.find((s) => s.id === a.serviceId)!;
      const startsAt = a.startsAt!, endsAt = new Date(Date.parse(startsAt) + service.durationMinutes * 60_000).toISOString();
      // Revérification juste avant d'écrire (la contrainte d'exclusion en base reste la protection finale).
      const busy = await c.deps.store.listAppointmentsBetween(c.bot.business.id, startsAt, endsAt);
      let created: AppointmentRow | null = null;
      if (!busy.some((b) => b.status === "confirmed" && overlaps(b, { startsAt, endsAt }))) {
        try { created = await c.deps.store.createAppointment({ businessId: c.bot.business.id, contactId: c.contact.id, serviceId: service.id, startsAt, endsAt, status: "confirmed", reminderSentAt: null }); }
        catch (e) { if (!(e instanceof SlotTakenError)) throw e; }
      }
      if (!created) {
        await sendText(c, Y(c, "Ce créneau vient d'être pris. Voici les créneaux restants :", "Ce créneau vient d'être pris. Voilà ceux qui restent :"));
        a.step = "slot"; a.startsAt = undefined; await showSlots(c); return;
      }
      if (a.rescheduleOf) await c.deps.store.updateAppointment(a.rescheduleOf, { status: "rescheduled" });
      await sendText(c, `✅ ${a.rescheduleOf ? "Rendez-vous déplacé" : "Rendez-vous confirmé"} : ${service.item.name}, ${formatDateTimeFr(startsAt)} chez ${biz(c)}.\n${Y(c, "Vous recevrez un rappel avant le rendez-vous. Pour annuler ou reporter, écrivez-moi « annuler mon rendez-vous ».", "Tu recevras un rappel avant le rendez-vous. Pour annuler ou reporter, écris-moi « annuler mon rendez-vous ».")}`);
      await c.deps.store.insertNotification({
        businessId: c.bot.business.id, kind: "appointment_booked", conversationId: c.conv.id,
        title: `Rendez-vous ${a.rescheduleOf ? "déplacé" : "réservé"} : ${service.item.name}`,
        body: `${formatDateTimeFr(startsAt)} · ${c.contact.displayName ?? c.contact.whatsappId}`
      });
      cancelAppointmentFlow(c);
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// Annulation / report
// ---------------------------------------------------------------------------

export async function startCancel(c: Ctx, mode: "cancel" | "reschedule") {
  const upcoming = (await c.deps.store.listUpcomingAppointments(c.contact.id, c.now.toISOString())).filter((a) => a.status === "confirmed");
  if (!upcoming.length) { await sendText(c, Y(c, "Je ne vois aucun rendez-vous à venir à votre nom. Écrivez « rendez-vous » pour en prendre un.", "Je ne vois aucun rendez-vous à venir à ton nom. Écris « rendez-vous » pour en prendre un.")); return; }
  const services = await c.data.services();
  const label = (a: AppointmentRow) => `${services.find((s) => s.id === a.serviceId)?.item.name ?? "Rendez-vous"} — ${formatDateTimeFr(a.startsAt)}`;
  c.state.flow = "cancel_appointment";
  c.state.cancelChoices = upcoming.map((a) => a.id);
  c.state.appointment = { step: "confirm", rescheduleOf: mode === "reschedule" ? "pending" : undefined };
  if (upcoming.length === 1) {
    c.state.menu = undefined;
    await sendText(c, `${label(upcoming[0])}\n${mode === "cancel" ? Y(c, "Voulez-vous l'annuler ? (oui / non)", "Tu veux l'annuler ? (oui / non)") : Y(c, "Voulez-vous le déplacer ? (oui / non)", "Tu veux le déplacer ? (oui / non)")}`);
    return;
  }
  await sendText(c, `${Y(c, "Lequel ?", "Lequel ?")}\n${upcoming.map((a, i) => `${i + 1}. ${label(a)}`).join("\n")}`);
}

export async function handleCancelStep(c: Ctx, text: string) {
  const ids = c.state.cancelChoices ?? [];
  const mode = c.state.appointment?.rescheduleOf ? "reschedule" : "cancel";
  let targetId: string | undefined;
  if (ids.length === 1) {
    if (isNo(text)) { cancelAppointmentFlow(c); await sendText(c, "D'accord, je ne change rien."); return; }
    if (!isYes(text)) { await sendText(c, "Répondez par oui ou non."); return; }
    targetId = ids[0];
  } else {
    const idx = pickNumber(text, ids.length);
    if (idx === null) { await sendText(c, "Répondez par le numéro du rendez-vous."); return; }
    targetId = ids[idx];
  }
  const appt = await c.deps.store.getAppointment(targetId);
  if (!appt || appt.contactId !== c.contact.id) { cancelAppointmentFlow(c); await sendText(c, "Je ne retrouve pas ce rendez-vous."); return; }
  if (mode === "reschedule") {
    cancelAppointmentFlow(c);
    await startAppointment(c, { rescheduleOf: appt.id, serviceId: appt.serviceId });
    return;
  }
  await c.deps.store.updateAppointment(appt.id, { status: "cancelled" });
  await c.deps.store.insertNotification({ businessId: c.bot.business.id, kind: "appointment_cancelled", conversationId: c.conv.id, title: "Rendez-vous annulé", body: `${formatDateTimeFr(appt.startsAt)} · ${c.contact.displayName ?? c.contact.whatsappId}` });
  cancelAppointmentFlow(c);
  await sendText(c, `Rendez-vous annulé. ${Y(c, "Écrivez « rendez-vous » si vous souhaitez en reprendre un.", "Écris « rendez-vous » si tu veux en reprendre un.")}`);
}
