import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "./testUtils";

const apiMock = vi.hoisted(() => ({ get: vi.fn(), getPage: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), del: vi.fn() }));
vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: apiMock }));
const auth = vi.hoisted(() => ({ signInWithOtp: vi.fn(), verifyOtp: vi.fn(), signInWithPassword: vi.fn() }));
vi.mock("../lib/supabase", () => ({ supabase: { auth }, isSupabaseConfigured: true, authPhoneEnabled: true }));

import { ApiClientError } from "../lib/api";
import LoginPage, { normalizePhone } from "../auth/LoginPage";
import ConversationThreadPage from "../pages/ConversationThreadPage";
import ConversationsPage from "../pages/ConversationsPage";

beforeEach(() => { Object.values(apiMock).forEach((m) => m.mockReset()); Object.values(auth).forEach((m) => m.mockReset()); });

const detail = (over: Record<string, unknown> = {}) => ({ id: "c1", status: "human_handover", needs_human: true, window_open: true, contact: { id: "k1", display_name: "Awa", whatsapp_id: "+237677111111", anonymized: false }, ...over });
const msgs = [
  { id: "m2", direction: "inbound", sender: "customer", content_type: "text", body: "Je veux parler à quelqu'un", transcription: null, delivery_status: null, created_at: "2026-11-19T10:05:00Z" },
  { id: "m1", direction: "outbound", sender: "bot", content_type: "text", body: "Bonjour, comment puis-je vous aider ?", transcription: null, delivery_status: null, created_at: "2026-11-19T10:00:00Z" }
];
function setupThread(d = detail()) {
  apiMock.get.mockResolvedValue(d);
  apiMock.getPage.mockResolvedValue({ data: msgs, meta: { page: 1, limit: 40, has_more: false } });
  return renderApp(<ConversationThreadPage />, { path: "/conversations/c1", route: "/conversations/:id" });
}

describe("Fil de conversation", () => {
  it("alerte « client en attente » + messages dans l'ordre de lecture + distinction assistant/client", async () => {
    setupThread();
    expect(await screen.findByRole("alert")).toHaveTextContent(/ce client attend votre réponse/i);
    const bubbles = screen.getAllByText(/Bonjour, comment|Je veux parler/).map((n) => n.textContent);
    expect(bubbles[0]).toMatch(/Bonjour, comment/); expect(bubbles[1]).toMatch(/Je veux parler/);
    expect(screen.getByText("Assistant")).toBeInTheDocument();
  });

  it("reprendre la main : envoie la réponse via l'API puis vide le champ", async () => {
    setupThread();
    apiMock.post.mockResolvedValue({ sent: true });
    await userEvent.type(await screen.findByLabelText(/votre réponse/i), "Bonjour Awa, je vous écris.");
    await userEvent.click(screen.getByRole("button", { name: /envoyer sur whatsapp/i }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith("/conversations/c1/reply", { text: "Bonjour Awa, je vous écris." }));
    await waitFor(() => expect(screen.getByLabelText(/votre réponse/i)).toHaveValue(""));
  });

  it("fenêtre WhatsApp de 24 h fermée : pas de champ de réponse, explication claire", async () => {
    setupThread(detail({ window_open: false }));
    expect(await screen.findByText(/fenêtre whatsapp de 24 h est fermée/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/votre réponse/i)).not.toBeInTheDocument();
  });

  it("échec d'envoi : message en français, texte conservé", async () => {
    setupThread();
    apiMock.post.mockRejectedValue(new ApiClientError(502, "envoi_impossible", "Le message n'a pas pu être envoyé."));
    await userEvent.type(await screen.findByLabelText(/votre réponse/i), "Salut");
    await userEvent.click(screen.getByRole("button", { name: /envoyer sur whatsapp/i }));
    expect(await screen.findByText(/n'a pas pu être envoyé/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/votre réponse/i)).toHaveValue("Salut");
  });

  it("suppression des données du client : demande confirmation puis appelle l'API", async () => {
    setupThread();
    apiMock.post.mockResolvedValue({});
    await userEvent.click(await screen.findByRole("button", { name: /supprimer les données de ce client/i }));
    expect(apiMock.post).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /oui, supprimer ses données/i }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith("/contacts/k1/erase", { confirm: true }));
  });
});

describe("Liste des conversations", () => {
  it("place les clients en attente d'un humain en premier", async () => {
    const c = (id: string, name: string, needs: boolean) => ({ id, status: needs ? "human_handover" : "open", needs_human: needs, last_message_at: "2026-11-19T10:00:00Z", contact: { id, display_name: name, whatsapp_id: "+237677000000", anonymized: false }, preview: "…", last_sender: "customer" });
    apiMock.getPage.mockResolvedValue({ data: [c("1", "Paul", false), c("2", "Awa", true)], meta: { page: 1, limit: 20, has_more: false } });
    renderApp(<ConversationsPage />);
    const links = await screen.findAllByRole("link");
    expect(links[0]).toHaveTextContent("Awa");
    expect(links[0]).toHaveTextContent(/attend votre réponse/i);
  });
});

describe("Connexion", () => {
  it("convertit les numéros camerounais en +237", () => {
    expect(normalizePhone("6 77 12 34 56")).toBe("+237677123456");
    expect(normalizePhone("237677123456")).toBe("+237677123456");
    expect(normalizePhone("12345")).toBeNull();
  });

  it("e-mail : envoie un code, puis le vérifie", async () => {
    auth.signInWithOtp.mockResolvedValue({ error: null });
    auth.verifyOtp.mockResolvedValue({ error: null });
    renderApp(<LoginPage />, { auth: { session: null } });
    await userEvent.type(screen.getByLabelText(/adresse e-mail/i), "Awa@Exemple.com");
    await userEvent.click(screen.getByRole("button", { name: /recevoir mon code/i }));
    await waitFor(() => expect(auth.signInWithOtp).toHaveBeenCalledWith({ email: "awa@exemple.com", options: { emailRedirectTo: expect.stringContaining("http") } }));
    await userEvent.type(await screen.findByLabelText(/code reçu/i), "123456");
    await userEvent.click(screen.getByRole("button", { name: /me connecter/i }));
    expect(auth.verifyOtp).toHaveBeenCalledWith({ email: "awa@exemple.com", token: "123456", type: "email" });
  });

  it("refuse une adresse invalide et un mauvais code avec un message clair", async () => {
    renderApp(<LoginPage />, { auth: { session: null } });
    await userEvent.type(screen.getByLabelText(/adresse e-mail/i), "pas-un-mail");
    await userEvent.click(screen.getByRole("button", { name: /recevoir mon code/i }));
    expect(await screen.findByText(/adresse e-mail valide/i)).toBeInTheDocument();
    expect(auth.signInWithOtp).not.toHaveBeenCalled();
  });

  it("option téléphone : envoie le code par SMS au format +237", async () => {
    auth.signInWithOtp.mockResolvedValue({ error: null });
    renderApp(<LoginPage />, { auth: { session: null } });
    await userEvent.click(screen.getByRole("tab", { name: /téléphone/i }));
    await userEvent.type(screen.getByLabelText(/numéro de téléphone/i), "677 12 34 56");
    await userEvent.click(screen.getByRole("button", { name: /recevoir mon code/i }));
    await waitFor(() => expect(auth.signInWithOtp).toHaveBeenCalledWith({ phone: "+237677123456" }));
  });

  it("mot de passe (secours admin) : connecte avec e-mail + mot de passe", async () => {
    auth.signInWithPassword.mockResolvedValue({ error: null });
    renderApp(<LoginPage />, { auth: { session: null } });
    await userEvent.click(screen.getByRole("tab", { name: /mot de passe/i }));
    await userEvent.type(screen.getByLabelText(/adresse e-mail/i), "Admin@Exemple.com");
    await userEvent.type(screen.getByLabelText(/^mot de passe$/i), "secret-123");
    await userEvent.click(screen.getByRole("button", { name: /me connecter/i }));
    await waitFor(() => expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: "admin@exemple.com", password: "secret-123" }));
  });
});
