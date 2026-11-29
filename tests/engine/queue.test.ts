import { beforeEach, describe, expect, it } from "vitest";
import { handleQueueBatchWith, isIncomingJob, retryDelaySeconds } from "../../apps/api/src/engine/queue";
import { detectBotLoop } from "../../apps/api/src/engine/ratelimit";
import { ZernioError } from "../../apps/api/src/whatsapp/zernio-client";
import { makeWorld, type World } from "./helpers";

let w: World;
interface M { id: string; body: unknown; attempts: number; acked: boolean; retried: number | null; ack(): void; retry(o?: { delaySeconds?: number }): void }
const msg = (id: string, body: unknown, attempts = 1): M => ({ id, body, attempts, acked: false, retried: null, ack() { this.acked = true; }, retry(o) { this.retried = o?.delaySeconds ?? 0; } });
beforeEach(() => { w = makeWorld(); });

describe("consommateur de la Queue", () => {
  it("traite un lot, répond une fois par message et accuse réception", async () => {
    const a = msg("1", w.job("Bonjour")), b = msg("2", w.job("horaires ?", { from: "+237670000002" }));
    await handleQueueBatchWith({ messages: [a, b] } as any, w.deps);
    expect(a.acked && b.acked).toBe(true);
    expect(w.messenger.sent.map((s) => s.to).sort()).toEqual(["+237670000001", "+237670000002"].sort());
    expect(w.store.processed).toHaveLength(2); // webhook_events.processed_at posé
  });
  it("les messages d'un même client sont traités dans l'ordre d'arrivée", async () => {
    const first = w.job("Bonjour", { receivedAt: "2026-11-23T08:00:00Z" }), second = w.job("horaires ?", { receivedAt: "2026-11-23T08:00:05Z" });
    await handleQueueBatchWith({ messages: [msg("2", second), msg("1", first)] } as any, w.deps);
    expect(w.messenger.sent[0].text).toContain("Chez Mado");
    expect(w.messenger.sent[w.messenger.sent.length - 1].text).toContain("Lun–Ven");
  });
  it("erreur temporaire : nouvelle tentative avec délai croissant, sans accuser", async () => {
    w.messenger.failNext = 5;
    const a = msg("1", w.job("Bonjour"), 3);
    await handleQueueBatchWith({ messages: [a] } as any, w.deps);
    expect(a.acked).toBe(false);
    expect(a.retried).toBe(retryDelaySeconds(3));
    expect(retryDelaySeconds(1)).toBe(10); expect(retryDelaySeconds(3)).toBe(40); expect(retryDelaySeconds(20)).toBe(300);
  });
  it("après un échec temporaire, la reprise ne répond qu'une fois", async () => {
    const job = w.job("Bonjour");
    w.messenger.failNext = 1;
    const a = msg("1", job);
    await handleQueueBatchWith({ messages: [a] } as any, w.deps);
    expect(a.retried).not.toBeNull();
    const b = msg("1", job, 2);
    await handleQueueBatchWith({ messages: [b] } as any, w.deps);
    expect(b.acked).toBe(true);
    const texts = w.messenger.sent.map((s) => s.text);
    expect(new Set(texts).size).toBe(texts.length);
  });
  it("erreur permanente (4xx Zernio) : accusé, jamais réessayé", async () => {
    w.messenger.sendText = async () => { throw new ZernioError("fenêtre", "window_closed", 403); };
    const a = msg("1", w.job("Bonjour"));
    await handleQueueBatchWith({ messages: [a] } as any, w.deps);
    expect(a.acked).toBe(true); expect(a.retried).toBeNull();
  });
  it("message invalide : écarté sans planter", async () => {
    const bad = msg("1", { n: "importe quoi" });
    await handleQueueBatchWith({ messages: [bad] } as any, w.deps);
    expect(bad.acked).toBe(true);
    expect(isIncomingJob(bad.body)).toBe(false);
  });
  it("inondation par un même client : au-delà de la limite, abandon silencieux", async () => {
    w.deps.rateLimiter = { allow: async () => false };
    const a = msg("1", w.job("Bonjour"));
    await handleQueueBatchWith({ messages: [a] } as any, w.deps);
    expect(a.acked).toBe(true);
    expect(w.messenger.sent).toHaveLength(0);
  });
});

describe("détection de boucle bot-à-bot", () => {
  const m = (direction: "inbound" | "outbound", body: string) => ({ conversationId: "c", providerMessageId: Math.random().toString(), direction, sender: direction === "inbound" ? "customer" : "bot", contentType: "text", body }) as any;
  it("répondeur automatique", () => { expect(detectBotLoop("Réponse automatique : nous reviendrons vers vous", [])).toMatchObject({ loop: true, reason: "auto_reply" }); });
  it("écho de notre message", () => { expect(detectBotLoop("Bonjour et bienvenue", [m("outbound", "Bonjour et bienvenue")])).toMatchObject({ loop: true, reason: "echo_of_bot" }); });
  it("même message 3 fois d'affilée", () => { expect(detectBotLoop("ok", [m("inbound", "ok"), m("outbound", "x"), m("inbound", "ok"), m("outbound", "y"), m("inbound", "ok")])).toMatchObject({ loop: true, reason: "ping_pong" }); });
  it("conversation normale : pas de boucle", () => { expect(detectBotLoop("Bonjour", [m("outbound", "Salut")])).toEqual({ loop: false }); });
});
