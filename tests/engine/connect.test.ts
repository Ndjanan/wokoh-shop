import { beforeEach, describe, expect, it } from "vitest";
import { getConnectionStatus, startConnection, type ConnectDeps } from "../../apps/api/src/whatsapp/connect";
import type { AccountRow, WhatsappStore } from "../../apps/api/src/whatsapp/store";

let row: AccountRow | null; let reqs: { path: string; req: any }[]; let upserts: any[]; let botStatus: string[];
let accountsResponse: any;
const store = {
  findAccountByBotId: async () => row, getBusinessName: async () => "Chez Mado",
  upsertAccount: async (r: any) => { upserts.push(r); row = { botId: r.botId, businessId: r.businessId, zernioAccountId: r.zernioAccountId ?? row?.zernioAccountId ?? null, zernioProfileId: r.zernioProfileId ?? row?.zernioProfileId ?? null, phoneNumber: r.phoneNumber ?? row?.phoneNumber ?? null, connectionStatus: r.connectionStatus ?? row?.connectionStatus ?? null, coexistence: r.coexistence ?? row?.coexistence ?? false }; },
  setBotStatus: async (_b: string, s: string) => { botStatus.push(s); }
} as unknown as WhatsappStore;
const deps = (): ConnectDeps => ({
  store, publicDashboardUrl: "https://app.demo.test/",
  client: { request: async (path: string, req: any) => { reqs.push({ path, req }); if (path === "/v1/profiles") return { profile: { _id: "prof1" } }; if (path === "/v1/connect/whatsapp") return { authUrl: "https://zernio.com/connect/x", state: "st" }; if (path === "/v1/accounts") return accountsResponse; throw new Error("inattendu " + path); }, requestRaw: async () => { throw new Error("non utilisé"); } }
});
beforeEach(() => { row = { botId: "b1", businessId: "m1", zernioAccountId: null, zernioProfileId: null, phoneNumber: null, connectionStatus: null, coexistence: false }; reqs = []; upserts = []; botStatus = []; accountsResponse = { accounts: [] }; });

describe("connexion WhatsApp (coexistence)", () => {
  it("crée le profil Zernio avec externalId = business_id puis renvoie l'adresse de connexion hébergée", async () => {
    const r = await startConnection({} as any, "b1", {}, deps());
    expect(r).toMatchObject({ authUrl: "https://zernio.com/connect/x", profileId: "prof1" });
    expect(reqs[0]).toMatchObject({ path: "/v1/profiles", req: { method: "POST", body: { name: "Chez Mado", externalId: "m1" } } });
    expect(reqs[1].req.query).toMatchObject({ profileId: "prof1", onboarding: "business_app", signup: "hosted", redirect_url: "https://app.demo.test/whatsapp?connected=1" });
    expect(upserts[0]).toMatchObject({ connectionStatus: "pending", coexistence: true });
    expect(botStatus).toEqual(["pending_connection"]);
  });
  it("Cloud API seule : onboarding=api, coexistence=false", async () => {
    await startConnection({} as any, "b1", { onboarding: "api" }, deps());
    expect(reqs[1].req.query.onboarding).toBe("api");
    expect(upserts[0].coexistence).toBe(false);
  });
  it("réutilise le profil existant", async () => {
    row!.zernioProfileId = "profX";
    await startConnection({} as any, "b1", {}, deps());
    expect(reqs.some((r) => r.path === "/v1/profiles")).toBe(false);
    expect(reqs[0].req.query.profileId).toBe("profX");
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
});
