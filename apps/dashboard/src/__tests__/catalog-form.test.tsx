import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "./testUtils";

const apiMock = vi.hoisted(() => ({ get: vi.fn(), getPage: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), del: vi.fn() }));
vi.mock("../lib/api", async (orig) => ({ ...(await orig<typeof import("../lib/api")>()), api: apiMock }));
const upload = vi.hoisted(() => vi.fn());
vi.mock("../lib/images", () => ({ uploadItemImage: (...a: unknown[]) => upload(...a) }));

import CatalogFormPage from "../pages/CatalogFormPage";

beforeEach(() => { Object.values(apiMock).forEach((m) => m.mockReset()); upload.mockReset(); });
const form = () => renderApp(<CatalogFormPage />, { path: "/catalogue/nouveau", route: "/catalogue/nouveau" });

describe("Formulaire article", () => {
  it("refuse un nom vide et un prix non numérique, sans appeler l'API", async () => {
    form();
    await userEvent.click(screen.getByRole("button", { name: /ajouter l'article/i }));
    expect(await screen.findByText(/donnez un nom/i)).toBeInTheDocument();
    expect(screen.getByText(/prix en FCFA, en chiffres/i)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Nom"), "Robe");
    await userEvent.type(screen.getByLabelText(/prix/i), "12,5");
    await userEvent.click(screen.getByRole("button", { name: /ajouter l'article/i }));
    expect(screen.getByText(/prix en FCFA, en chiffres/i)).toBeInTheDocument();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it("envoie un produit avec prix entier, variantes découpées et stock illimité — sans business_id", async () => {
    apiMock.post.mockResolvedValue({ id: "i1" });
    form();
    await userEvent.type(screen.getByLabelText("Nom"), "Robe wax");
    await userEvent.type(screen.getByLabelText(/prix/i), "15000");
    await userEvent.click(screen.getByRole("button", { name: /ajouter un choix/i }));
    await userEvent.type(screen.getByLabelText(/nom du choix/i), "Taille");
    await userEvent.type(screen.getByLabelText(/valeurs possibles/i), "S, M ,L, M");
    await userEvent.click(screen.getByRole("button", { name: /ajouter l'article/i }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledTimes(1));
    const [path, body] = apiMock.post.mock.calls[0];
    expect(path).toBe("/catalog");
    expect(body).toEqual({ kind: "product", name: "Robe wax", price_xaf: 15000, description: null, category: null, variants: [{ name: "Taille", options: ["S", "M", "L"] }], is_available: true, stock_quantity: null });
    expect(body).not.toHaveProperty("business_id");
  });

  it("stock compté : exige un nombre puis l'envoie", async () => {
    apiMock.post.mockResolvedValue({ id: "i1" });
    form();
    await userEvent.type(screen.getByLabelText("Nom"), "Sac");
    await userEvent.type(screen.getByLabelText(/prix/i), "8000");
    await userEvent.click(screen.getByRole("radio", { name: /je compte mon stock/i }));
    await userEvent.click(screen.getByRole("button", { name: /ajouter l'article/i }));
    expect(await screen.findByText(/quantité en stock \(un nombre\)/i)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/quantité en stock/i), "12");
    await userEvent.click(screen.getByRole("button", { name: /ajouter l'article/i }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalled());
    expect(apiMock.post.mock.calls[0][1]).toMatchObject({ stock_quantity: 12 });
  });

  it("service : propose une durée et n'envoie pas de stock", async () => {
    apiMock.post.mockResolvedValue({ id: "i1" });
    form();
    await userEvent.click(screen.getByRole("radio", { name: /un service/i }));
    expect(screen.queryByText(/je compte mon stock/i)).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Nom"), "Tresses");
    await userEvent.type(screen.getByLabelText(/prix/i), "5000");
    await userEvent.selectOptions(screen.getByLabelText(/durée du service/i), "90");
    await userEvent.click(screen.getByRole("button", { name: /ajouter l'article/i }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalled());
    const body = apiMock.post.mock.calls[0][1];
    expect(body).toMatchObject({ kind: "service", service: { duration_minutes: 90 } });
    expect(body).not.toHaveProperty("stock_quantity");
  });

  it("envoie les photos choisies APRÈS création, et signale celles qui échouent", async () => {
    apiMock.post.mockResolvedValue({ id: "i1" });
    upload.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("réseau"));
    form();
    await userEvent.type(screen.getByLabelText("Nom"), "Robe");
    await userEvent.type(screen.getByLabelText(/prix/i), "1000");
    fireEvent.change(screen.getByTestId("pending-photos"), { target: { files: [new File(["a"], "a.jpg", { type: "image/jpeg" }), new File(["b"], "b.jpg", { type: "image/jpeg" })] } });
    expect(await screen.findByText("a.jpg")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /ajouter l'article/i }));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    expect(upload.mock.calls[0][0]).toBe("i1");
    expect(await screen.findByText(/1 photo\(s\) n'ont pas pu être envoyées/i)).toBeInTheDocument();
  });

  it("affiche le message d'erreur de l'API", async () => {
    const { ApiClientError } = await import("../lib/api");
    apiMock.post.mockRejectedValue(new ApiClientError(422, "donnees_invalides", "Informations invalides ou non autorisées : price_xaf."));
    form();
    await userEvent.type(screen.getByLabelText("Nom"), "Robe");
    await userEvent.type(screen.getByLabelText(/prix/i), "1000");
    await userEvent.click(screen.getByRole("button", { name: /ajouter l'article/i }));
    expect(await screen.findByText(/informations invalides/i)).toBeInTheDocument();
  });
});
