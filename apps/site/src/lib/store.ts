/**
 * Source de données du site, choisie AU BUILD :
 *  - PUBLIC_API_URL défini  → catalogue, FAQ et coordonnées viennent de l'API publique du client (donc de Supabase,
 *    filtrés sur SON entreprise). Si l'API répond mal, le build ÉCHOUE : on ne publie jamais de données de démo par erreur.
 *  - PUBLIC_API_URL absent  → données locales de démonstration (src/data/*), pratique pour le développement.
 * Pour mettre le site à jour après un changement de catalogue : relancer le build (hook de déploiement Cloudflare Pages).
 */
import { products as demoProducts, categories as demoCategories, catSlug, type Product } from '../data/products';
import { faqs as demoFaqs } from '../data/faqs';

export { catSlug };
export type { Product };
export type Faq = { q: string; a: string };

const API = ((import.meta.env.PUBLIC_API_URL as string | undefined) || process.env.PUBLIC_API_URL || '').replace(/\/+$/, '');
export const usingApi = API !== '';

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${API}${path}`);
  if (!res.ok) throw new Error(`[site] L'API publique a répondu ${res.status} sur ${path}. Vérifiez PUBLIC_API_URL et que le Worker du client est déployé avec son BUSINESS_ID.`);
  return res.json() as Promise<T>;
}

const slugify = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const SIZE_VARIANT = /taille|pointure|size/i;

type ApiItem = { id: string; name: string; description: string | null; price_xaf: number; variants: { name: string; options: string[] }[]; category: string | null; available: boolean; images: string[] };

function toProduct(i: ApiItem, rank: number): Product {
  const cat = i.category ?? 'Divers';
  return {
    slug: `${slugify(i.name) || 'article'}-${i.id.slice(0, 6)}`, // URL propre, unique et stable
    name: i.name, category: cat, price: i.price_xaf,
    description: i.description ?? '', features: [], sizes: i.variants.filter((v) => SIZE_VARIANT.test(v.name)).flatMap((v) => v.options),
    available: i.available, popularity: Math.max(1, 100 - rank), // plus récent = plus haut (pas de fausse statistique de ventes)
    color: '#D4D4D4', shape: 'accessory', image: i.images[0] ? `${API}${i.images[0]}` : undefined,
    keywords: [...i.name.toLowerCase().split(/\s+/), cat.toLowerCase()]
  };
}

async function load() {
  if (!usingApi) return { products: demoProducts, categories: demoCategories, faqs: demoFaqs as Faq[] };
  const items: ApiItem[] = [];
  for (let page = 1; page <= 20; page++) {
    const r = await get<{ data: ApiItem[]; meta: { total: number; limit: number } }>(`/public/catalog?limit=50&page=${page}`);
    items.push(...r.data);
    if (items.length >= r.meta.total || r.data.length === 0) break;
  }
  const faqs = (await get<{ data: { question: string; answer: string }[] }>('/public/faqs')).data.map((f) => ({ q: f.question, a: f.answer }));
  const products = items.map(toProduct);
  return { products, categories: [...new Set(products.map((p) => p.category))].sort(), faqs };
}

const data = await load();
export const products: Product[] = data.products;
export const categories: string[] = data.categories;
export const faqs: Faq[] = data.faqs;
