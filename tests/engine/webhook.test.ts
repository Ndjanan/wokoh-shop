import { beforeEach, describe, expect, it } from "vitest";
import { processZernioWebhook, type RouteDeps } from "../../apps/api/src/whatsapp/routes";
import { hmacSha256Hex, normalizeZernioEvent, timingSafeEqualHex, verifyZernioSignature } from "../../apps/api/src/whatsapp/webhook";
import { makeNormalizer, toE164 } from "../../apps/api/src/whatsapp/phone";
import type { WhatsappStore } from "../../apps/api/src/whatsapp/store";
import type { IncomingJob } from "../../packages/shared/src/contracts";
import received from "./fixtures/zernio_message_received.json";

const SECRET = "whsec_test";
const norm = makeNormalizer();

function fakeStore() {
  const events = new Map<string, { processed: boolean }>();
  const calls: string[] = [];
  const store = {
    events, calls,
    async findAccountByZernioId(id: string) { return id === "acc1" ? { botId: "b1", businessId: "m1", zernioAccountId: "acc1", zernioProfileId: "p1", phoneNumber: "+237699999999", connectionStatus: "connected", coexistence: true } : null; },
    async findAccountByBotId() { return null; }, async findAccountByProfileId() { return null; },
    async insertWebhookEvent(_p: string, id: string) { if (events.has(id)) return { inserted: false, processed: events.get(id)!.processed }; events.set(id, { processed: false }); return { inserted: true, processed: false }; },
    async markWebhookProcessed(_p: string, id: string) { events.get(id)!.processed = true; },
    async upsertConversationLink(bot: string, phone: string, zid: string) { calls.push(`link:${bot}:${phone}:${zid}`); },
    async getConversationLink() { return null; },
    async updateDeliveryStatus(id: string, s: string) { calls.push(`status:${id}:${s}`); },
    async markHandoverByLink(bot: string, zid: string) { calls.push(`handover:${bot}:${zid}`); },
    async upsertAccount() {}, async setBotStatus() {}, async getBusinessName() { return null; }
  };
  return store as typeof store & WhatsappStore;
}

let store: ReturnType<typeof fakeStore>;
let queued: IncomingJob[];
let deps: RouteDeps;
const bg = (p: Promise<unknown>) => p;
async function post(body: unknown, opts: { sig?: string | null; secret?: string } = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const signature = opts.sig === undefined ? await hmacSha256Hex(SECRET, raw) : opts.sig;
  return processZernioWebhook({ rawBody: raw, signature, secret: opts.secret ?? SECRET }, deps, bg);
}
beforeEach(() => {
  store = fakeStore(); queued = [];
  deps = { store, enqueue: async (j) => { queued.push(j); }, normalize: norm, log: () => undefined };
});

describe("signature HMAC", () => {
  it("accepte la bonne signature et refuse les autres", async () => {
    const raw = '{"id":"e1"}';
    expect(await verifyZernioSignature(raw, await hmacSha256Hex(SECRET, raw), SECRET)).toBe(true);
    expect(await verifyZernioSignature(raw, "abc", SECRET)).toBe(false);
    expect(await verifyZernioSignature(raw, null, SECRET)).toBe(false);
    expect(await verifyZernioSignature(raw, await hmacSha256Hex(SECRET, raw), undefined)).toBe(false); // jamais sans secret
    expect(await verifyZernioSignature(raw + " ", await hmacSha256Hex(SECRET, raw), SECRET)).toBe(false); // corps modifié
  });
  it("comparaison à longueur égale uniquement", () => { expect(timingSafeEqualHex("aa", "aaa")).toBe(false); expect(timingSafeEqualHex("ab", "ab")).toBe(true); });
  it("la signature est bien en hexadécimal minuscule de 64 caractères", async () => { expect(await hmacSha256Hex("k", "x")).toMatch(/^[0-9a-f]{64}$/); });
});

describe("route du webhook", () => {
  it("signature invalide : 401, rien n'est écrit ni enfilé", async () => {
    const r = await post(received, { sig: "00" });
    expect(r.status).toBe(401);
    expect(store.events.size).toBe(0);
    expect(queued).toHaveLength(0);
  });
  it("secret absent : 401", async () => { expect((await post(received, { secret: "" })).status).toBe(401); });
  it("JSON invalide : 400 ; identifiant manquant : 400", async () => {
    expect((await post("pas du json")).status).toBe(400);
    expect((await post({ event: "message.received" })).status).toBe(400);
  });
  it("message entrant : enregistré AVANT l'accusé, lien conversation sauvegardé, job enfilé", async () => {
    const r = await post(received);
    expect(r.status).toBe(200);
    expect(store.events.has("evt_1")).toBe(true);
    expect(store.calls).toContain("link:b1:+237670000001:conv-zid");
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ eventId: "evt_1", botId: "b1", businessId: "m1", from: "+237670000001", providerMessageId: "wamid.IN1", type: "text", text: "Bonjour, vous avez des robes ?" });
  });
  it("doublon déjà traité : ignoré (pas de second job)", async () => {
    await post(received); store.events.get("evt_1")!.processed = true;
    const r = await post(received);
    expect((r.body as any).data.duplicate).toBe(true);
    expect(queued).toHaveLength(1);
  });
  it("doublon NON traité (consommateur pas passé) : ré-enfilé", async () => {
    await post(received); await post(received);
    expect(queued).toHaveLength(2); // le consommateur dédoublonne grâce au providerMessageId
  });
  it("compte inconnu : accusé 200, rien d'enfilé", async () => {
    const r = await post({ ...received, account: { accountId: "inconnu", profileId: "x" } });
    expect(r.status).toBe(200);
    expect(queued).toHaveLength(0);
  });
  it("file indisponible : 503 pour que Zernio réessaie", async () => {
    deps.enqueue = async () => { throw new Error("queue down"); };
    expect((await post(received)).status).toBe(503);
  });
  it("base indisponible à l'enregistrement : 503", async () => {
    store.insertWebhookEvent = async () => { throw new Error("db down"); };
    expect((await post(received)).status).toBe(503);
  });
  it("accusés de livraison : statut mis à jour", async () => {
    await post({ id: "evt_2", event: "message.read", message: { id: "x", platformMessageId: "wamid.OUT1", platform: "whatsapp", direction: "outgoing" }, account: { accountId: "acc1" } });
    expect(store.calls).toContain("status:wamid.OUT1:read");
  });
  it("le commerçant répond depuis l'appli WhatsApp Business : le bot passe en pause", async () => {
    await post({ id: "evt_3", event: "message.sent", message: { id: "y", platformMessageId: "wamid.OUT2", conversationId: "conv-zid", platform: "whatsapp", direction: "outgoing", metadata: { source: "whatsapp_business_app" } }, account: { accountId: "acc1" } });
    expect(store.calls).toContain("handover:b1:conv-zid");
  });
  it("événement de test Zernio : 200", async () => { expect((await post({ id: "t1", event: "webhook.test", test: true })).status).toBe(200); });
});

describe("normalisation des événements", () => {
  it("vocal, image, sticker, bouton, publicité", () => {
    const base = { id: "e", event: "message.received", account: { accountId: "a" }, message: { platform: "whatsapp", direction: "incoming", platformMessageId: "w", sender: { id: "237670000001" }, sentAt: "2026-11-23T08:00:00Z" } };
    const audio = normalizeZernioEvent({ ...base, message: { ...base.message, attachments: [{ type: "audio", payload: { id: "MEDIA9" } }] } } as any, norm);
    expect(audio).toMatchObject({ kind: "incoming", job: { type: "audio", mediaRef: "MEDIA9" } });
    const image = normalizeZernioEvent({ ...base, message: { ...base.message, text: "vous avez ça ?", attachments: [{ type: "image", id: "IMG1" }] } } as any, norm);
    expect(image).toMatchObject({ job: { type: "image", mediaRef: "IMG1", text: "vous avez ça ?" } });
    const sticker = normalizeZernioEvent({ ...base, message: { ...base.message, attachments: [{ type: "sticker" }] } } as any, norm);
    expect(sticker).toMatchObject({ job: { type: "other" } });
    const tap = normalizeZernioEvent({ ...base, message: { ...base.message, metadata: { interactiveType: "button_reply", interactiveId: "oui" } } } as any, norm);
    expect(tap).toMatchObject({ job: { type: "text", text: "oui" } });
    const ad = normalizeZernioEvent({ ...base, message: { ...base.message, text: "Bonjour", metadata: { referral: { ctwa_clid: "c", source_id: "ad42" } } } } as any, norm);
    expect(ad).toMatchObject({ job: { referral: { source: "click_to_whatsapp", adId: "ad42" } } });
  });
  it("ignore : autre plateforme, message sortant, mode « standby » (autre application propriétaire)", () => {
    const base = { id: "e", event: "message.received", account: { accountId: "a" } };
    const m = { platform: "whatsapp", direction: "incoming", platformMessageId: "w", sender: { id: "1" }, text: "x" };
    expect(normalizeZernioEvent({ ...base, message: { ...m, platform: "instagram" } } as any, norm)).toMatchObject({ kind: "ignored", reason: "not_whatsapp" });
    expect(normalizeZernioEvent({ ...base, message: { ...m, direction: "outgoing" } } as any, norm)).toMatchObject({ kind: "ignored", reason: "not_incoming" });
    expect(normalizeZernioEvent({ ...base, message: { ...m, metadata: { standby: true } } } as any, norm)).toMatchObject({ kind: "ignored", reason: "standby" });
  });
  it("numéros : E.164, numéro local camerounais complété", () => {
    expect(toE164("237 670 00 00 01")).toBe("+237670000001");
    expect(toE164("670000001")).toBe("+237670000001");
    expect(makeNormalizer(() => { throw new Error("x"); })("237670000001")).toBe("+237670000001");
  });
});
