import { beforeEach, describe, expect, it } from "vitest";
import { createMessengerFromDeps } from "../../apps/api/src/whatsapp/messenger";
import { createZernioClient, toZernioError, ZernioError } from "../../apps/api/src/whatsapp/zernio-client";
import type { WhatsappStore } from "../../apps/api/src/whatsapp/store";

interface Rec { url: string; init: any }
let calls: Rec[]; let responses: (() => Response | Promise<Response>)[];
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
const fetchImpl = (async (url: string, init: any) => { calls.push({ url, init }); const next = responses.shift(); if (!next) throw new Error("plus de réponse prévue"); return next(); }) as unknown as typeof fetch;
const store = { findAccountByBotId: async () => ({ botId: "b1", businessId: "m1", zernioAccountId: "acc1" }), getConversationLink: async (_b: string, phone: string) => (phone === "+237670000001" ? "conv-zid" : null) } as unknown as WhatsappStore;
const sleeps: number[] = [];
function messenger() {
  const client = createZernioClient({ ZERNIO_API_KEY: "key_test" }, { fetchImpl, sleep: async (ms) => { sleeps.push(ms); } });
  return createMessengerFromDeps({ client, store, now: () => Date.parse("2026-11-23T08:00:00Z"), sleep: async () => undefined });
}
beforeEach(() => { calls = []; responses = []; sleeps.length = 0; });

describe("envoi de texte", () => {
  it("POST sur la conversation avec accountId, message, Authorization et Idempotency-Key", async () => {
    responses.push(json(200, { success: true, data: { messageId: "wamid.OUT1", conversationId: "conv-zid" } }));
    const r = await messenger().sendText({ botId: "b1", to: "+237670000001", text: "Bonjour", idempotencyKey: "k1" });
    expect(r.providerMessageId).toBe("wamid.OUT1");
    expect(calls[0].url).toBe("https://zernio.com/api/v1/inbox/conversations/conv-zid/messages");
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers["Authorization"]).toBe("Bearer key_test");
    expect(calls[0].init.headers["Idempotency-Key"]).toBe("k1");
    expect(JSON.parse(calls[0].init.body)).toEqual({ accountId: "acc1", message: "Bonjour" });
  });
  it("conversation inconnue : erreur claire, aucun appel réseau", async () => {
    await expect(messenger().sendText({ botId: "b1", to: "+237600000000", text: "x", idempotencyKey: "k" })).rejects.toMatchObject({ code: "conversation_unknown" });
    expect(calls).toHaveLength(0);
  });
  it("429 : attend Retry-After puis réussit avec la MÊME clé", async () => {
    responses.push(json(429, { error: "trop vite", code: "rate_limited" }, { "Retry-After": "2" }), json(200, { data: { messageId: "wamid.OUT2" } }));
    const r = await messenger().sendText({ botId: "b1", to: "+237670000001", text: "x", idempotencyKey: "k2" });
    expect(r.providerMessageId).toBe("wamid.OUT2");
    expect(sleeps[0]).toBe(2000);
    expect(calls.map((c) => c.init.headers["Idempotency-Key"])).toEqual(["k2", "k2"]);
  });
  it("500 ambigu : réconcilie avant de réessayer — message retrouvé, PAS de second envoi", async () => {
    responses.push(json(500, { error: "boom" }), json(200, { messages: [{ id: "wamid.FOUND", direction: "outgoing", message: "Bonjour", createdAt: "2026-11-23T08:00:01Z" }] }));
    const r = await messenger().sendText({ botId: "b1", to: "+237670000001", text: "Bonjour", idempotencyKey: "k3" });
    expect(r.providerMessageId).toBe("wamid.FOUND");
    expect(calls.filter((c) => c.init.method === "POST")).toHaveLength(1);
    expect(calls[1].url).toContain("sortOrder=desc");
  });
  it("500 puis rien trouvé : un nouvel envoi est tenté", async () => {
    responses.push(json(500, { error: "boom" }), json(200, { messages: [] }), json(200, { data: { messageId: "wamid.OUT4" } }));
    const r = await messenger().sendText({ botId: "b1", to: "+237670000001", text: "Bonjour", idempotencyKey: "k4" });
    expect(r.providerMessageId).toBe("wamid.OUT4");
  });
  it("fenêtre de 24 h fermée (Meta 131047) : erreur typée, jamais réessayée", async () => {
    responses.push(json(403, { error: "window", code: "platform_api_error", type: "platform_error", platformError: { code: 131047 } }));
    await expect(messenger().sendText({ botId: "b1", to: "+237670000001", text: "x", idempotencyKey: "k5" })).rejects.toMatchObject({ kind: "window_closed" });
    expect(calls).toHaveLength(1);
  });
  it("clé API invalide : erreur « auth », pas de nouvelle tentative", async () => {
    responses.push(json(401, { error: "bad key", code: "invalid_credentials" }));
    await expect(messenger().sendText({ botId: "b1", to: "+237670000001", text: "x", idempotencyKey: "k6" })).rejects.toMatchObject({ kind: "auth" });
    expect(calls).toHaveLength(1);
  });
  it("texte trop long : tronqué à la limite WhatsApp", async () => {
    responses.push(json(200, { data: { messageId: "m" } }));
    await messenger().sendText({ botId: "b1", to: "+237670000001", text: "a".repeat(9000), idempotencyKey: "k7" });
    expect(JSON.parse(calls[0].init.body).message.length).toBeLessThanOrEqual(4000);
  });
});

describe("images, modèles, médias", () => {
  it("image : attachmentUrl + attachmentType", async () => {
    responses.push(json(200, { data: { messageId: "m" } }));
    await messenger().sendImage({ botId: "b1", to: "+237670000001", imageUrl: "https://img/x.jpg", caption: "Robe", idempotencyKey: "k" });
    expect(JSON.parse(calls[0].init.body)).toEqual({ accountId: "acc1", attachmentUrl: "https://img/x.jpg", attachmentType: "image", message: "Robe" });
  });
  it("modèle : template.elements[0] avec nom, langue et variables du corps", async () => {
    responses.push(json(200, { data: { messageId: "m" } }));
    await messenger().sendTemplate({ botId: "b1", to: "+237670000001", templateName: "rappel_rdv", variables: ["Awa", "Coupe"], idempotencyKey: "k" });
    expect(JSON.parse(calls[0].init.body).template).toEqual({ elements: [{ name: "rappel_rdv", language: "fr", components: [{ type: "body", parameters: [{ type: "text", text: "Awa" }, { type: "text", text: "Coupe" }] }] }] });
  });
  it("téléchargement média : Authorization + accountId, type MIME conservé", async () => {
    responses.push(() => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "Content-Type": "audio/ogg; codecs=opus" } }));
    const m = await messenger().downloadMedia({ botId: "b1", mediaRef: "MEDIA1" });
    expect(m.mime).toBe("audio/ogg");
    expect(m.data.byteLength).toBe(3);
    expect(calls[0].url).toBe("https://zernio.com/api/v1/whatsapp/media/MEDIA1?accountId=acc1");
    expect(calls[0].init.headers["Authorization"]).toBe("Bearer key_test");
  });
  it("média supprimé par Meta (400) : erreur définitive", async () => {
    responses.push(json(400, { error: "expired" }));
    await expect(messenger().downloadMedia({ botId: "b1", mediaRef: "OLD" })).rejects.toMatchObject({ kind: "invalid_request" });
  });
});

describe("classification des erreurs Zernio", () => {
  it("codes Meta et statuts HTTP", () => {
    expect(toZernioError(403, { platformError: { code: 131047 } }).kind).toBe("window_closed");
    expect(toZernioError(400, { platformError: { code: 131056 } }).kind).toBe("recipient_rate");
    expect(toZernioError(400, { code: "TEMPLATE_REQUIRED" }).kind).toBe("template_error");
    expect(toZernioError(402, {}).kind).toBe("balance");
    expect(toZernioError(403, { code: "feature_not_available" }).kind).toBe("inbox_required");
    expect(toZernioError(503, {}).kind).toBe("server");
    expect(toZernioError(500, {}).ambiguous).toBe(true);
    expect(new ZernioError("x", "invalid_request", 400).retryable).toBe(false);
  });
});
