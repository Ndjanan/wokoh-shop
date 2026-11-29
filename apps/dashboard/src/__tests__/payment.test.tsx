import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "./testUtils";

const apiMock = vi.hoisted(() => ({ get: vi.fn(), getPage: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), del: vi.fn() }));
vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: apiMock }));

import PaymentReceivedButton from "../components/PaymentReceivedButton";
import { ApiClientError } from "../lib/api";
import OrdersPage from "../pages/OrdersPage";

const order = (over: Record<string, unknown> = {}) => ({ id: "o1", order_number: "CMD-0001", status: "paid", delivery_mode: "pickup", delivery_address: null, customer_name: "Awa", customer_phone: "+237677111111", total_xaf: 15000, paid_at: null, created_at: "2026-11-19T10:00:00Z", ...over });

beforeEach(() => { Object.values(apiMock).forEach((m) => m.mockReset()); });

describe("Bouton « Paiement reçu »", () => {
  it("demande d'abord confirmation avec le montant, et n'appelle PAS l'API tant qu'on n'a pas confirmé", async () => {
    renderApp(<PaymentReceivedButton orderId="o1" orderNumber="CMD-0001" amount={15000} onDone={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: /paiement reçu/i }));
    expect(screen.getByRole("dialog")).toHaveTextContent(/15\s000 FCFA/);
    await userEvent.click(screen.getByRole("button", { name: /pas encore/i }));
    expect(apiMock.post).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("confirme via l'API, prévient le commerçant et notifie le parent", async () => {
    apiMock.post.mockResolvedValue(order({ status: "paid", already_paid: false }));
    const onDone = vi.fn();
    renderApp(<PaymentReceivedButton orderId="o1" orderNumber="CMD-0001" amount={15000} onDone={onDone} />);
    await userEvent.click(screen.getByRole("button", { name: /paiement reçu/i }));
    await userEvent.click(screen.getByRole("button", { name: /oui, j'ai reçu/i }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(apiMock.post).toHaveBeenCalledWith("/orders/o1/payment-received");
    expect(await screen.findByText(/votre client a été prévenu/i)).toBeInTheDocument();
  });

  it("bloque le double clic pendant l'envoi", async () => {
    let finish!: (v: unknown) => void;
    apiMock.post.mockReturnValue(new Promise((r) => { finish = r; }));
    renderApp(<PaymentReceivedButton orderId="o1" orderNumber="CMD-0001" amount={15000} onDone={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: /paiement reçu/i }));
    const yes = screen.getByRole("button", { name: /oui, j'ai reçu/i });
    await userEvent.click(yes); await userEvent.click(yes);
    expect(apiMock.post).toHaveBeenCalledTimes(1);
    finish(order());
  });

  it("affiche l'erreur en français et laisse la fenêtre ouverte pour réessayer", async () => {
    apiMock.post.mockRejectedValue(new ApiClientError(502, "confirmation_impossible", "Impossible de confirmer le paiement pour le moment. Réessayez dans un instant."));
    const onDone = vi.fn();
    renderApp(<PaymentReceivedButton orderId="o1" orderNumber="CMD-0001" amount={15000} onDone={onDone} />);
    await userEvent.click(screen.getByRole("button", { name: /paiement reçu/i }));
    await userEvent.click(screen.getByRole("button", { name: /oui, j'ai reçu/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/impossible de confirmer/i);
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("Liste des commandes", () => {
  it("n'offre « Paiement reçu » que sur les commandes en attente de paiement", async () => {
    apiMock.getPage.mockResolvedValue({ data: [order({ id: "o1", order_number: "CMD-1", status: "awaiting_payment" }), order({ id: "o2", order_number: "CMD-2", status: "paid" }), order({ id: "o3", order_number: "CMD-3", status: "delivered" })], meta: { page: 1, limit: 20, has_more: false } });
    renderApp(<OrdersPage />);
    expect(await screen.findByText("CMD-1")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /paiement reçu/i })).toHaveLength(1);
    expect(screen.getByText("En attente de paiement")).toBeInTheDocument(); // libellés du contrat commun
    expect(screen.getByText("Livrée")).toBeInTheDocument();
  });

  it("état vide chaleureux et erreur avec bouton Réessayer", async () => {
    apiMock.getPage.mockResolvedValueOnce({ data: [], meta: { page: 1, limit: 20, has_more: false } });
    const { unmount } = renderApp(<OrdersPage />);
    expect(await screen.findByText(/aucune commande ici/i)).toBeInTheDocument();
    unmount();
    apiMock.getPage.mockRejectedValueOnce(new ApiClientError(0, "reseau", "Pas de connexion. Vérifiez votre réseau puis réessayez.")).mockResolvedValueOnce({ data: [order()], meta: { page: 1, limit: 20, has_more: false } });
    renderApp(<OrdersPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/pas de connexion/i);
    await userEvent.click(screen.getByRole("button", { name: /réessayer/i }));
    expect(await screen.findByText("CMD-0001")).toBeInTheDocument();
  });
});
