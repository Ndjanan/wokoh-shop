import { describe, expect, it } from "vitest";
import { whatsappDiagnostic } from "../../apps/api/src/whatsapp/diagnostic";

const NOW = Date.parse("2026-12-02T10:30:00Z");
const URL_ = "https://w.test/webhooks/zernio";
// Faux client Supabase minimal : chaque table renvoie ses lignes ; maybeSingle / limit / order / eq / gte sont des no-op chaînables.
function fakeDb(t: Record<string, any>) {
  const q = (rows: any) => { const o: any = { select: () => o, eq: () => o, gte: () => o, order: () => o, limit: () => o, maybeSingle: async () => ({ data: Array.isArray(rows) ? rows[0] ?? null : rows }), then: (r: any) => r({ data: Array.isArray(rows) ? rows : rows ? [rows] : [] }) }; return o; };
  return { from: (name: string) => q(t[name]) } as any;
}
const client = (accounts: any[], hooks: any[]) => ({ request: async (p: string) => (p === "/v1/accounts" ? { accounts } : { webhooks: hooks }) }) as any;
const good = {
  bots: { is_enabled: true, status: "active" },
  whatsapp_accounts: { zernio_account_id: "acc1", phone_number: "+237656106225", connection_status: "connected" }
};
const run = (tables: any, accounts: any[], hooks: any[]) => whatsappDiagnostic("m1", { db: fakeDb({ ...good, ...tables }), client: client(accounts, hooks), publicApiUrl: "https://w.test", now: () => NOW });
const by = (s: any[], id: string) => s.find((x) => x.id === id);

describe("diagnostic WhatsApp", () => {
  const okHook = { url: URL_, isActive: true, events: ["message.received", "message.sent"] };
  it("tout est bon mais aucun message client reçu : l'étape « reçus » est neutre et demande un test", async () => {
    const s = await run({ webhook_events: [{ created_at: "2026-12-02T10:00:39Z", processed_at: "2026-12-02T10:00:40Z", payload: { event: "webhook.test" } }], messages: [] }, [{ _id: "acc1" }], [okHook]);
    expect(by(s, "bot").ok).toBe(true); expect(by(s, "link").ok).toBe(true); expect(by(s, "zaccount").ok).toBe(true); expect(by(s, "webhook").ok).toBe(true);
    expect(by(s, "received")).toMatchObject({ ok: null }); expect(by(s, "received").detail).toMatch(/Aucun message client/);
  });
  it("webhook absent / désactivé / sans message.received → à réparer", async () => {
    expect(by(await run({}, [{ _id: "acc1" }], []), "webhook")).toMatchObject({ ok: false });
    expect(by(await run({}, [{ _id: "acc1" }], [{ ...okHook, isActive: false, failureCount: 10 }]), "webhook")).toMatchObject({ ok: false });
    expect(by(await run({}, [{ _id: "acc1" }], [{ ...okHook, events: ["message.sent"] }]), "webhook").detail).toMatch(/message\.received/);
  });
  it("assistant en pause, compte Zernio absent", async () => {
    const s = await run({ bots: { is_enabled: false, status: "paused" } }, [], [okHook]);
    expect(by(s, "bot").ok).toBe(false); expect(by(s, "zaccount").ok).toBe(false);
  });
  it("message reçu mais jamais traité → file d'attente ; traité sans réponse → envoi", async () => {
    const ev = { created_at: "2026-12-02T10:10:00Z", processed_at: null, payload: { event: "message.received" } };
    expect(by(await run({ webhook_events: [ev], messages: [] }, [{ _id: "acc1" }], [okHook]), "queue")).toMatchObject({ ok: false });
    const s = await run({ webhook_events: [{ ...ev, processed_at: "2026-12-02T10:10:02Z" }], messages: [{ direction: "inbound", sender: "customer", created_at: "2026-12-02T10:10:00Z" }] }, [{ _id: "acc1" }], [okHook]);
    expect(by(s, "queue").ok).toBe(true); expect(by(s, "reply")).toMatchObject({ ok: false });
  });
  it("réponse envoyée → tout vert", async () => {
    const payload = { event: "message.received", id: "e9", account: { accountId: "acc1" }, message: { id: "m9", platformMessageId: "w9", platform: "whatsapp", direction: "incoming", text: "Salut", sender: { id: "237654888084" } } };
    const ev = { created_at: "2026-12-02T10:10:00Z", processed_at: "2026-12-02T10:10:02Z", payload };
    const s = await run({ webhook_events: [ev], messages: [{ direction: "outbound", sender: "bot", delivery_status: "delivered", created_at: "2026-12-02T10:10:03Z" }, { direction: "inbound", sender: "customer", created_at: "2026-12-02T10:10:00Z" }] }, [{ _id: "acc1" }], [okHook]);
    expect(s.every((x) => x.ok === true)).toBe(true);
  });

  describe("lecture du dernier message (pourquoi un message « traité » reste sans réponse)", () => {
    const msg = (over: any = {}, account: any = { accountId: "acc1" }) => ({ event: "message.received", id: "e1", timestamp: "2026-12-02T10:10:00Z", account, message: { id: "m1", platformMessageId: "w1", platform: "whatsapp", direction: "incoming", text: "Bonjour", sender: { id: "237654888084" }, ...over } });
    const ev = (payload: any) => ({ created_at: "2026-12-02T10:10:00Z", processed_at: "2026-12-02T10:10:01Z", payload });
    const read = async (payload: any) => by(await run({ webhook_events: [ev(payload)], messages: [] }, [{ _id: "acc1" }], [okHook]), "read");
    it("standby : une autre application possède la conversation", async () => {
      const r = await read(msg({ metadata: { standby: true } }));
      expect(r.ok).toBe(false); expect(r.detail).toMatch(/AUTRE application/);
    });
    it("compte Zernio différent de celui relié", async () => {
      const r = await read(msg({}, { accountId: "autreCompte" }));
      expect(r.ok).toBe(false); expect(r.detail).toMatch(/autreCompte/);
    });
    it("message envoyé par le numéro de l'assistant lui-même", async () => {
      const r = await read(msg({ sender: { id: "237656106225" } }));
      expect(r.ok).toBe(false); expect(r.detail).toMatch(/lui-même/);
    });
    it("direction sortante / expéditeur illisible", async () => {
      expect((await read(msg({ direction: "outgoing" }))).detail).toMatch(/sortant/);
      expect((await read(msg({ sender: {} }))).detail).toMatch(/illisible/);
    });
    it("message normal : lu correctement", async () => {
      const r = await read(msg());
      expect(r.ok).toBe(true); expect(r.detail).toMatch(/Bonjour/);
    });
  });
});

describe("diagnostic : raison du traitement enregistrée par le moteur", () => {
  const okHook = { url: "https://w.test/webhooks/zernio", isActive: true, events: ["message.received"] };
  const payload = (p: any) => ({ event: "message.received", id: "e1", account: { accountId: "acc1" }, message: { id: "m1", platformMessageId: "w1", platform: "whatsapp", direction: "incoming", text: "Bonjour", sender: { id: "237654888084" } }, ...p });
  const go = (p: any, processed: string | null = "2026-12-02T10:10:02Z") => whatsappDiagnostic("m1", { db: fakeDb({ ...good, webhook_events: [{ created_at: "2026-12-02T10:10:00Z", processed_at: processed, payload: payload(p) }], messages: [] }), client: client([{ _id: "acc1" }], [okHook]), publicApiUrl: "https://w.test", now: () => NOW });
  it("erreur de traitement : affichée telle quelle", async () => {
    const s = await go({ _processing: { status: "error", detail: "Supabase: column foo does not exist", attempt: 2 } }, null);
    expect(by(s, "engine")).toMatchObject({ ok: false }); expect(by(s, "engine").detail).toMatch(/column foo does not exist/);
    expect(by(s, "queue").detail).toMatch(/column foo does not exist/);
  });
  it("message ignoré par le moteur : raison traduite", async () => {
    expect(by(await go({ _processing: { status: "ignored", detail: "unknown_bot" } }), "engine").detail).toMatch(/introuvable/);
    expect(by(await go({ _processing: { status: "ignored", detail: "bot_loop:auto_reply" } }), "engine").detail).toMatch(/robot/);
  });
  it("traité : étape verte", async () => {
    expect(by(await go({ _processing: { status: "processed" } }), "engine").ok).toBe(true);
  });
});
