import { beforeEach, describe, expect, it } from "vitest";
import { computeSlots, nextOpenDates, spreadSlots } from "../../apps/api/src/engine/slots";
import { parseDateChoice, parseTimeChoice } from "../../apps/api/src/engine/flows/appointment";
import { makeWorld, type World } from "./helpers";

let w: World;
beforeEach(() => { w = makeWorld(); });

describe("créneaux", () => {
  const hours = [1, 2, 3, 4, 5].map((d) => ({ weekday: d, opensAt: "08:00:00", closesAt: "12:00:00", isClosed: false })).concat([{ weekday: 0, opensAt: null as any, closesAt: null as any, isClosed: true }, { weekday: 6, opensAt: null as any, closesAt: null as any, isClosed: true }]);
  const now = new Date("2026-11-19T07:00:00Z");
  it("respecte horaires, durée, rendez-vous existants et délai minimum", () => {
    const s = computeSlots({ date: "2026-11-20", hours, durationMin: 60, bufferMin: 0, busy: [{ startsAt: "2026-11-20T08:00:00Z", endsAt: "2026-11-20T09:00:00Z" }], now });
    expect(s[0]).toBe("2026-11-20T07:00:00.000Z");
    expect(s).not.toContain("2026-11-20T08:00:00.000Z");
    expect(s[s.length - 1]).toBe("2026-11-20T10:00:00.000Z"); // dernier départ 11h pour finir à 12h
  });
  it("jour fermé : aucun créneau ; prochains jours d'ouverture sautent le week-end", () => {
    expect(computeSlots({ date: "2026-11-21", hours, durationMin: 60, bufferMin: 0, busy: [], now })).toHaveLength(0);
    expect(nextOpenDates(hours, "2026-11-21", 2)).toEqual(["2026-11-23", "2026-11-24"]);
  });
  it("le tampon entre rendez-vous est pris en compte", () => {
    const s = computeSlots({ date: "2026-11-20", hours, durationMin: 60, bufferMin: 30, busy: [{ startsAt: "2026-11-20T08:00:00Z", endsAt: "2026-11-20T09:00:00Z" }], now });
    expect(s).not.toContain("2026-11-20T09:00:00.000Z");   // collé au rendez-vous précédent
    expect(s).toContain("2026-11-20T09:30:00.000Z");       // 30 min de tampon respectées
  });
  it("répartit les propositions", () => { expect(spreadSlots(["a", "b", "c", "d", "e", "f", "g", "h"], 3)).toHaveLength(3); });
  it("comprend « demain », « lundi », « 25/11 », « 14h30 »", () => {
    expect(parseDateChoice("demain", "2026-11-23", [])).toBe("2026-11-24");
    expect(parseDateChoice("vendredi", "2026-11-23", [])).toBe("2026-11-27");
    expect(parseDateChoice("le 25/11", "2026-11-23", [])).toBe("2026-11-25");
    expect(parseDateChoice("2", "2026-11-23", ["2026-11-23", "2026-11-24"])).toBe("2026-11-24");
    expect(parseTimeChoice("à 14h30 svp")).toBe("14:30");
    expect(parseTimeChoice("9h")).toBe("09:00");
  });
});

describe("parcours rendez-vous (5.7)", () => {
  it("réserve un créneau libre et prévient le commerçant", async () => {
    await w.say("Je voudrais un rendez-vous");
    const slots = await w.say("demain");
    expect(slots).toContain("mardi 24 novembre");
    expect(slots).toMatch(/1\. 8h/);
    const confirm = await w.say("1");
    expect(confirm).toContain("Coupe femme");
    const done = await w.say("oui");
    expect(done).toContain("Rendez-vous confirmé");
    const a = w.store.appointments[0];
    expect(a.status).toBe("confirmed");
    expect(a.startsAt).toBe("2026-11-24T07:00:00.000Z");
    expect(a.endsAt).toBe("2026-11-24T08:00:00.000Z");
    expect(w.store.notifications.some((n) => n.kind === "appointment_booked")).toBe(true);
  });
  it("jamais de double réservation : créneau pris entre-temps → nouvelles propositions", async () => {
    await w.say("Je voudrais un rendez-vous"); await w.say("demain"); await w.say("1");
    await w.store.createAppointment({ businessId: "m1", contactId: "autre", serviceId: "s1", startsAt: "2026-11-24T07:00:00.000Z", endsAt: "2026-11-24T08:00:00.000Z", status: "confirmed" });
    const r = await w.say("oui");
    expect(r).toContain("vient d'être pris");
    expect(w.store.appointments).toHaveLength(1);
  });
  it("jour fermé (dimanche) : le dit et redemande", async () => {
    await w.say("Je voudrais un rendez-vous");
    const r = await w.say("dimanche");
    expect(r).toMatch(/fermé/);
  });
  it("annulation d'un rendez-vous", async () => {
    await w.say("Je voudrais un rendez-vous"); await w.say("demain"); await w.say("1"); await w.say("oui");
    const ask = await w.say("annuler mon rendez-vous");
    expect(ask).toContain("Coupe femme");
    const r = await w.say("oui");
    expect(r).toContain("annulé");
    expect(w.store.appointments[0].status).toBe("cancelled");
    expect(w.store.notifications.some((n) => n.kind === "appointment_cancelled")).toBe(true);
  });
  it("report : ancien rendez-vous « rescheduled », nouveau confirmé", async () => {
    await w.say("Je voudrais un rendez-vous"); await w.say("demain"); await w.say("1"); await w.say("oui");
    await w.say("je veux décaler mon rendez-vous"); await w.say("oui");
    await w.say("mercredi"); await w.say("1");
    const r = await w.say("oui");
    expect(r).toContain("déplacé");
    expect(w.store.appointments.map((a) => a.status).sort()).toEqual(["confirmed", "rescheduled"]);
  });
  it("aucun service configuré : honnête, propose le commerçant", async () => {
    w.store.services = [];
    const r = await w.say("Je voudrais un rendez-vous");
    expect(r).toContain("commerçant");
  });
});
