import { describe, expect, it } from "vitest";
import { findItemByLink, findItemByName } from "../../apps/api/src/engine/search";
import type { CatalogItem } from "../../apps/api/src/engine/types";

const mk = (id: string, name: string): CatalogItem => ({
  id, businessId: "b", kind: "product", name, description: null, aiDescription: null, priceXaf: 5000,
  variants: [], stockQuantity: null, isAvailable: true, category: null, imagePath: null
} as unknown as CatalogItem);

const items = [
  mk("a1b2c3d4-0000-4000-8000-000000000001", "Ensemble pull court et pantalon gris"),
  mk("ffeedd11-0000-4000-8000-000000000002", "Ensemble pull court et pantalon bleu ciel")
];

describe("lien de fiche produit collé par le client", () => {
  it("retrouve l'article exact par le suffixe d'identifiant", () => {
    const url = "https://wokoh-shop.viro9543.workers.dev/produits/ensemble-pull-court-et-pantalon-gris-a1b2c3";
    expect(findItemByLink(url, items)?.id).toBe(items[0].id);
    expect(findItemByName(`Je veux ça ${url}`, items)?.id).toBe(items[0].id);
  });
  it("distingue deux articles au nom presque identique", () => {
    const url = "https://x.dev/produits/ensemble-pull-court-et-pantalon-bleu-ciel-ffeedd?utm=1";
    expect(findItemByLink(url, items)?.id).toBe(items[1].id);
  });
  it("ignore un lien sans rapport", () => {
    expect(findItemByLink("https://example.com/autre", items)).toBeNull();
  });
});
