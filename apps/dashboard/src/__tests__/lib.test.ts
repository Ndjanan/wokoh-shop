import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.fn();
const signOut = vi.fn();
vi.mock("../lib/supabase", () => ({ supabase: { auth: { getSession: (...a: unknown[]) => getSession(...a), signOut: (...a: unknown[]) => signOut(...a) } } }));

import { api, ApiClientError } from "../lib/api";
import { addDays, formatXaf, phoneDisplay, startOfDayWat, startOfWeekWat, timeAgo } from "../lib/format";

const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("client API", () => {
  beforeEach(() => { getSession.mockResolvedValue({ data: { session: { access_token: "jwt-123" } } }); signOut.mockReset(); });
  afterEach(() => vi.unstubAllGlobals());

  it("envoie le jeton Bearer et déballe { data }", async () => {
    const f = vi.fn().mockResolvedValue(res(200, { data: { ok: 1 } }));
    vi.stubGlobal("fetch", f);
    expect(await api.get("/summary")).toEqual({ ok: 1 });
    const [url, init] = f.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/business\/summary$/);
    expect(init.headers.Authorization).toBe("Bearer jwt-123");
  });

  it("n'envoie jamais de business_id : le corps part tel que donné", async () => {
    const f = vi.fn().mockResolvedValue(res(201, { data: { id: "x" } }));
    vi.stubGlobal("fetch", f);
    await api.post("/faqs", { question: "Q ?", answer: "R" });
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ question: "Q ?", answer: "R" });
  });

  it("transforme { error } en ApiClientError avec le message français de l'API", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(res(409, { error: { code: "acces_paused", message: "Votre assistant est en pause." } })));
    await expect(api.patch("/bot/enabled", { enabled: true })).rejects.toMatchObject({ status: 409, code: "acces_paused", message: "Votre assistant est en pause." });
  });

  it("401 : déconnecte et prévient en français", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(res(401, { error: { code: "non_authentifie", message: "Connexion requise." } })));
    await expect(api.get("/me")).rejects.toBeInstanceOf(ApiClientError);
    expect(signOut).toHaveBeenCalled();
  });

  it("panne réseau : message clair, sans détail technique", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(api.get("/me")).rejects.toMatchObject({ code: "reseau", message: expect.stringMatching(/connexion/i) });
  });

  it("sans session : n'appelle pas le réseau", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    await expect(api.get("/me")).rejects.toMatchObject({ status: 401 });
    expect(f).not.toHaveBeenCalled();
  });

  it("réponse non JSON (panne serveur) : message générique français", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>502</html>", { status: 502 })));
    await expect(api.get("/me")).rejects.toMatchObject({ message: expect.stringMatching(/erreur est survenue/) });
  });
});

describe("formats", () => {
  it("montants en FCFA avec espaces", () => { expect(formatXaf(7500).replace(/\s/g, " ")).toBe("7 500 FCFA"); expect(formatXaf(1250000).replace(/\s/g, " ")).toBe("1 250 000 FCFA"); });
  it("numéros camerounais lisibles", () => { expect(phoneDisplay("+237677123456")).toBe("+237 677 12 34 56"); expect(phoneDisplay(null)).toBe(""); });
  it("« il y a… »", () => {
    const now = Date.parse("2026-11-19T12:00:00Z");
    expect(timeAgo("2026-11-19T11:55:00Z", now)).toBe("il y a 5 min");
    expect(timeAgo("2026-11-19T09:00:00Z", now)).toBe("il y a 3 h");
    expect(timeAgo("2026-11-18T09:00:00Z", now)).toBe("hier");
  });
  it("les jours suivent l'heure du Cameroun (UTC+1)", () => {
    expect(startOfDayWat(new Date("2026-11-19T23:30:00Z")).toISOString()).toBe("2026-11-19T23:00:00.000Z"); // déjà le 20 à Yaoundé
    expect(startOfDayWat(new Date("2026-11-19T22:30:00Z")).toISOString()).toBe("2026-11-18T23:00:00.000Z");
    const monday = startOfWeekWat(new Date("2026-11-19T10:00:00Z")); // jeudi 19 nov. 2026
    expect(monday.toISOString()).toBe("2026-11-15T23:00:00.000Z"); // lundi 16 nov. 00:00 WAT
    expect(addDays(monday, 7).toISOString()).toBe("2026-11-22T23:00:00.000Z");
  });
});
