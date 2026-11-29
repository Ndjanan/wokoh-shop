import { screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { baseMe, renderApp } from "./testUtils";

const apiMock = vi.hoisted(() => ({ get: vi.fn(), getPage: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), del: vi.fn() }));
vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: apiMock }));
const upload = vi.hoisted(() => vi.fn());
vi.mock("../lib/images", () => ({ uploadItemImage: (...a: unknown[]) => upload(...a) }));

import { AuthContext } from "../auth/AuthProvider";
import { ToastProvider } from "../components/toast";
import { ApiClientError } from "../lib/api";
import type { Me } from "../lib/types";
import OnboardingPage from "../pages/OnboardingPage";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { render } from "@testing-library/react";

/** Petit « faux serveur » : l'état de /me évolue à mesure que les appels réussissent, comme en vrai. */
function fakeServer(initial: Me) {
  let me: Me = structuredClone(initial);
  const recompute = () => { const s = me.onboarding.steps!; me.onboarding.completed = Object.values(s).filter(Boolean).length; me.onboarding.done = me.onboarding.completed === 6; };
  const setStep = (k: keyof NonNullable<Me["onboarding"]["steps"]>) => { me.onboarding.steps![k] = true; recompute(); };
  apiMock.post.mockImplementation(async (path: string, body: any) => {
    if (path === "/register") { me.business = { ...baseMe().business!, business_name: body.business_name }; me.onboarding.steps = { business: true, payment: false, product: false, faq: false, whatsapp: false, activated: false }; recompute(); return { created: true }; }
    if (path === "/catalog") { setStep("product"); return { id: "item1" }; }
    if (path === "/faqs") { setStep("faq"); return { id: "f1" }; }
    throw new Error(`POST inattendu ${path}`);
  });
  apiMock.patch.mockImplementation(async (path: string, body: any) => {
    if (path === "/settings") { if (body.business?.momo_number) setStep("payment"); return {}; }
    if (path === "/bot/enabled") { setStep("activated"); return {}; }
    throw new Error(`PATCH inattendu ${path}`);
  });
  apiMock.get.mockImplementation(async (path: string) => { if (path === "/whatsapp/status") { setStep("whatsapp"); return { connected: true }; } throw new Error(`GET inattendu ${path}`); });
  return { current: () => me };
}

function Harness({ server, children }: { server: ReturnType<typeof fakeServer>; children: ReactNode }) {
  const [me, setMe] = useState<Me>(server.current());
  const value = { session: { user: { id: "u1" } } as never, loading: false, me, meError: null, signOut: async () => {}, refreshMe: async () => { const m = structuredClone(server.current()); setMe(m); return m; } };
  return <AuthContext.Provider value={value}><ToastProvider><MemoryRouter initialEntries={["/demarrage"]}><Routes><Route path="/demarrage" element={children} /><Route path="*" element={<div>accueil</div>} /></Routes></MemoryRouter></ToastProvider></AuthContext.Provider>;
}
const mount = (server: ReturnType<typeof fakeServer>) => render(<Harness server={server}><OnboardingPage /></Harness>);
const noBusiness = (): Me => ({ ...baseMe(), business: null, bot: null, onboarding: { steps: null, completed: 0, total: 6, done: false } });

beforeEach(() => { Object.values(apiMock).forEach((m) => m.mockReset()); upload.mockReset(); });

describe("Parcours de démarrage guidé", () => {
  it("mène un nouveau commerçant de « nom du commerce » jusqu'à l'assistant activé, en 6 étapes", async () => {
    const server = fakeServer(noBusiness());
    mount(server);

    // 1. nom du commerce (obligatoire)
    expect(screen.getByText("Étape 1 sur 6")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /continuer/i }));
    expect(await screen.findByText(/entrez le nom de votre commerce/i)).toBeInTheDocument();
    expect(apiMock.post).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText(/nom du commerce/i), "Chez Awa");
    await userEvent.type(screen.getByLabelText("Ville"), "Yaoundé");
    await userEvent.click(screen.getByRole("button", { name: /continuer/i }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith("/register", { business_name: "Chez Awa", business_type: "", city: "Yaoundé" }));

    // 2. Mobile Money
    expect(await screen.findByText("Étape 2 sur 6")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /continuer/i }));
    expect(await screen.findByText(/numéro sur lequel vos clients vous paient/i)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/numéro mobile money/i), "6 77 12 34 56");
    await userEvent.click(screen.getByRole("button", { name: /continuer/i }));
    await waitFor(() => expect(apiMock.patch).toHaveBeenCalledWith("/settings", { business: { momo_number: "6 77 12 34 56", payment_instructions: "" } }));

    // 3. premier article (+ photo)
    expect(await screen.findByText("Étape 3 sur 6")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/nom de l'article/i), "Robe en pagne");
    await userEvent.type(screen.getByLabelText(/prix/i), "15000");
    fireEvent.change(screen.getByTestId("onboarding-photo"), { target: { files: [new File(["x"], "robe.jpg", { type: "image/jpeg" })] } });
    upload.mockResolvedValue({});
    await userEvent.click(screen.getByRole("button", { name: /ajouter et continuer/i }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith("/catalog", { kind: "product", name: "Robe en pagne", price_xaf: 15000 }));
    expect(upload).toHaveBeenCalledWith("item1", expect.any(File));

    // 4. première FAQ (idée tapotable)
    expect(await screen.findByText("Étape 4 sur 6")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Livrez-vous ?" }));
    expect(screen.getByLabelText(/question d'un client/i)).toHaveValue("Livrez-vous ?");
    await userEvent.type(screen.getByLabelText(/votre réponse/i), "Oui, 1 500 FCFA dans Yaoundé.");
    await userEvent.click(screen.getByRole("button", { name: /ajouter et continuer/i }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith("/faqs", { question: "Livrez-vous ?", answer: "Oui, 1 500 FCFA dans Yaoundé." }));

    // 5. WhatsApp : « pas encore » puis connecté
    expect(await screen.findByText("Étape 5 sur 6")).toBeInTheDocument();
    apiMock.get.mockResolvedValueOnce({ connected: false });
    await userEvent.click(screen.getByRole("button", { name: /j'ai terminé la connexion/i }));
    expect(await screen.findByText(/pas encore terminée/i)).toBeInTheDocument();
    expect(screen.getByText("Étape 5 sur 6")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /j'ai terminé la connexion/i }));

    // 6. activation
    expect(await screen.findByText("Étape 6 sur 6")).toBeInTheDocument();
    expect(screen.queryAllByText("Compléter")).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: /activer mon assistant/i }));
    expect(await screen.findByText(/votre assistant est prêt/i)).toBeInTheDocument();
    expect(apiMock.patch).toHaveBeenCalledWith("/bot/enabled", { enabled: true });
  });

  it("reprend à la première étape non terminée", () => {
    const me = baseMe({ onboarding: { steps: { business: true, payment: true, product: true, faq: false, whatsapp: false, activated: false }, completed: 3, total: 6, done: false } });
    mount(fakeServer(me));
    expect(screen.getByText("Étape 4 sur 6")).toBeInTheDocument();
  });

  it("une étape facultative peut être passée, pas la première", async () => {
    mount(fakeServer(baseMe({ onboarding: { steps: { business: true, payment: false, product: false, faq: false, whatsapp: false, activated: false }, completed: 1, total: 6, done: false } })));
    await userEvent.click(screen.getByRole("button", { name: /passer cette étape/i }));
    expect(screen.getByText("Étape 3 sur 6")).toBeInTheDocument();
  });

  it("WhatsApp non connecté : propose de revenir à l'étape de connexion", async () => {
    const m = baseMe({ onboarding: { steps: { business: true, payment: true, product: true, faq: true, whatsapp: false, activated: false }, completed: 4, total: 6, done: false } });
    mount(fakeServer(m));
    await userEvent.click(screen.getByRole("button", { name: /passer cette étape/i })); // 5 -> 6
    apiMock.patch.mockRejectedValue(new ApiClientError(409, "whatsapp_non_connecte", "Connectez d'abord votre numéro WhatsApp pour activer votre assistant."));
    await userEvent.click(screen.getByRole("button", { name: /activer mon assistant/i }));
    await userEvent.click(await screen.findByRole("button", { name: /connecter whatsapp/i }));
    expect(screen.getByText("Étape 5 sur 6")).toBeInTheDocument();
  });

  it("déjà terminé : redirige vers l'accueil", () => {
    const me = baseMe({ onboarding: { steps: { business: true, payment: true, product: true, faq: true, whatsapp: true, activated: true }, completed: 6, total: 6, done: true } });
    renderApp(<OnboardingPage />, { auth: { me }, path: "/demarrage", route: "/demarrage" });
    expect(screen.getByText("autre page")).toBeInTheDocument();
  });
});
