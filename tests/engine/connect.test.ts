import { beforeEach, describe, expect, it } from "vitest";
import { ensureWebhook, getConnectionStatus, startConnection, type ConnectDeps } from "../../apps/api/src/whatsapp/connect";
import type { AccountRow, WhatsappStore } from "../../apps/api/src/whatsapp/store";

let row: AccountRow | null; let reqs: { path: string; req: any }[]; let upserts: any[]; let botStatus: string[];
let accountsResponse: any; let owners: Record<string, AccountRow>;
const store = {
  findAccountByBotId: async () => row, findAccountByZernioId: async (id: string) => owners[id] ?? null, getBusinessName: async () => "Chez Mado",
  upsertAccount: async (r: any) => { upserts.push(r); row = { botId: r.botId, businessId: r.businessId, zernioAccountId: r.zernioAccountId ?? row?.zernioAccountId ?? null, zernioProfileId: r.zernioProfileId ?? row?.zernioProfileId ?? null, phoneNumber: r.phoneNumber ?? row?.phoneNumber ?? null, connectionStatus: r.connectionStatus ?? row?.connectionStatus ?? null, coexistence: r.coexistence ?? row?.coexistence ?? false }; },
  setBotStatus: async (_b: string, s: string) => { botStatus.push(s); }
} as unknown as WhatsappStore;
const deps = (): ConnectDeps => ({
  store, publicDashboardUrl: "https://app.demo.test/",
  client: { request: async (path: string, req: any) => { reqs.push({ path, req }); if (path === "/v1/profiles") return { profile: { _id: "prof1" } }; if (path === "/v1/connect/whatsapp") return { authUrl: "https://zernio.com/connect/x", state: "st" }; if (path === "/v1/accounts") return accountsResponse; throw new Error("inattendu " + path); }, requestRaw: async () => { throw new Error("non utilisé"); } }
});
beforeEach(() => { row = { botId: "b1", businessId: "m1", zernioAccountId: null, zernioProfileId: null, phoneNumber: null, connectionStatus: null, coexistence: false }; reqs = []; upserts = []; botStatus = []; accountsResponse = { accounts: [] }; owners = {}; });

describe("connexion WhatsApp (coexistence)", () => {
  it("crée le profil Zernio avec externalId = business_id puis renvoie l'adresse de connexion hébergée", async () => {
    const r = await startConnection({} as any, "b1", {}, deps());
    expect(r).toMatchObject({ authUrl: "https://zernio.com/connect/x", profileId: "prof1" });
    expect(reqs.find((r) => r.path === "/v1/profiles")).toMatchObject({ path: "/v1/profiles", req: { method: "POST", body: { name: "Chez Mado", externalId: "m1" } } });
    expect(reqs.find((r) => r.path === "/v1/connect/whatsapp")!.req.query).toMatchObject({ profileId: "prof1", onboarding: "business_app", signup: "hosted", redirect_url: "https://app.demo.test/parametres?connected=1" });
    expect(upserts[0]).toMatchObject({ connectionStatus: "pending", coexistence: true });
    expect(botStatus).toEqual(["pending_connection"]);
  });
  it("Cloud API seule : onboarding=api, coexistence=false", async () => {
    await startConnection({} as any, "b1", { onboarding: "api" }, deps());
    expect(reqs.find((r) => r.path === "/v1/connect/whatsapp")!.req.query.onboarding).toBe("api");
    expect(upserts[0].coexistence).toBe(false);
  });
  it("réutilise le profil existant", async () => {
    row!.zernioProfileId = "profX";
    await startConnection({} as any, "b1", {}, deps());
    expect(reqs.some((r) => r.path === "/v1/profiles")).toBe(false);
    expect(reqs.find((r) => r.path === "/v1/connect/whatsapp")!.req.query.profileId).toBe("profX");
  });
  it("statut : non démarré → en attente → connecté (détecté via GET /v1/accounts)", async () => {
    row = null; expect((await getConnectionStatus({} as any, "b1", deps())).status).toBe("not_started");
    row = { botId: "b1", businessId: "m1", zernioAccountId: null, zernioProfileId: "prof1", phoneNumber: null, connectionStatus: "pending", coexistence: true };
    expect((await getConnectionStatus({} as any, "b1", deps())).status).toBe("pending");
    accountsResponse = { accounts: [{ _id: "acc9", platform: "whatsapp", username: "+237699999999" }] };
    const s = await getConnectionStatus({} as any, "b1", deps());
    expect(s).toMatchObject({ status: "connected", phoneNumber: "+237699999999", zernioAccountId: "acc9" });
    expect(row!.connectionStatus).toBe("connected");
  });

  describe("numéro déjà connecté chez Zernio (adoption automatique)", () => {
    const wa = (id: string, extra: any = {}) => ({ _id: id, platform: "whatsapp", username: "+237656106225", profileId: "profOther", ...extra });
    it("« Connecter » relie directement l'unique compte WhatsApp libre, sans créer de profil ni ouvrir Meta", async () => {
      accountsResponse = { accounts: [wa("acc1"), { _id: "ig1", platform: "instagram" }] };
      const r = await startConnection({} as any, "b1", {}, deps());
      expect(r).toMatchObject({ alreadyConnected: true, authUrl: "", profileId: "profOther" });
      expect(reqs.map((x) => x.path)).toEqual(["/v1/accounts"]);
      expect(upserts[0]).toMatchObject({ botId: "b1", businessId: "m1", zernioAccountId: "acc1", zernioProfileId: "profOther", phoneNumber: "+237656106225", connectionStatus: "connected" });
    });
    it("le statut relie aussi tout seul (ouverture de la page Paramètres)", async () => {
      row = null;
      accountsResponse = { accounts: [wa("acc1")] };
      // pas de ligne en base : le business_id ne peut pas être deviné ici → pas d'adoption, état « non démarré »
      expect((await getConnectionStatus({} as any, "b1", deps())).status).toBe("not_started");
      row = { botId: "b1", businessId: "m1", zernioAccountId: null, zernioProfileId: "prof1", phoneNumber: null, connectionStatus: "pending", coexistence: false };
      accountsResponse = { accounts: [wa("acc1", { profileId: "profOther" })] };
      const s = await getConnectionStatus({} as any, "b1", deps());
      expect(s).toMatchObject({ status: "connected", zernioAccountId: "acc1" });
    });
    it("ne devine jamais : deux comptes libres → parcours normal ; compte déjà pris par un autre commerce → ignoré", async () => {
      accountsResponse = { accounts: [wa("acc1"), wa("acc2")] };
      expect((await startConnection({} as any, "b1", {}, deps())).alreadyConnected).toBeUndefined();
      reqs = []; upserts = [];
      accountsResponse = { accounts: [wa("acc1")] };
      owners = { acc1: { botId: "autre", businessId: "m2", zernioAccountId: "acc1", zernioProfileId: "p", phoneNumber: null, connectionStatus: "connected", coexistence: false } };
      expect((await startConnection({} as any, "b1", {}, deps())).alreadyConnected).toBeUndefined();
      expect(upserts.every((u) => u.zernioAccountId !== "acc1")).toBe(true);
    });
    it("un compte déjà relié à ce bot est repris tel quel", async () => {
      accountsResponse = { accounts: [wa("acc1"), wa("acc2")] };
      owners = { acc2: { botId: "b1", businessId: "m1", zernioAccountId: "acc2", zernioProfileId: "pp", phoneNumber: "+237611111111", connectionStatus: "disconnected", coexistence: true } };
      const r = await startConnection({} as any, "b1", {}, deps());
      expect(r.alreadyConnected).toBe(true);
      expect(upserts[0]).toMatchObject({ zernioAccountId: "acc2", coexistence: true });
    });
  });
});

describe("ensureWebhook (Zernio doit envoyer les messages à ce Worker)", () => {
  const env: any = { ZERNIO_WEBHOOK_SECRET: "sec", APP_ENV: "prod" };
  const mk = (hooks: any[]) => { const calls: any[] = []; return { calls, deps: { client: { request: async (path: string, req: any = {}) => { calls.push({ path, req }); return req.method ? { ok: true } : { webhooks: hooks }; } } as any } }; };
  it("crée le webhook s'il manque", async () => {
    const { calls, deps } = mk([{ _id: "x", url: "https://autre.site/hook" }]);
    const r = await ensureWebhook(env, "https://w.test/", deps);
    expect(r).toEqual({ action: "created", url: "https://w.test/webhooks/zernio" });
    expect(calls[1]).toMatchObject({ path: "/v1/webhooks/settings", req: { method: "POST", body: { url: "https://w.test/webhooks/zernio", secret: "sec", isActive: true } } });
    expect(calls[1].req.body.events).toContain("message.received");
  });
  it("réactive et remet le secret d'un webhook désactivé (10 échecs consécutifs)", async () => {
    const { calls, deps } = mk([{ _id: "h1", url: "https://w.test/webhooks/zernio", isActive: false, failureCount: 10 }]);
    const r = await ensureWebhook(env, "https://w.test", deps);
    expect(r).toMatchObject({ action: "updated", wasActive: false });
    expect(calls[1]).toMatchObject({ req: { method: "PUT", body: { _id: "h1", isActive: true, secret: "sec" } } });
  });
  it("refuse sans secret", async () => {
    await expect(ensureWebhook({ APP_ENV: "prod" } as any, "https://w.test", mk([]).deps)).rejects.toThrow(/ZERNIO_WEBHOOK_SECRET/);
  });
});
