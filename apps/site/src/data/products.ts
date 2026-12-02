// Les articles viennent du CATALOGUE du tableau de bord (API, via PUBLIC_API_URL). Cette liste n'est qu'un repli local : vide.
export type Product = { slug: string; name: string; category: string; price: number; oldPrice?: number; description: string; features: string[]; sizes: string[]; available: boolean; popularity: number; color: string; shape: 'shoe' | 'heel' | 'sandal' | 'bag' | 'belt' | 'glasses' | 'accessory'; image?: string; keywords: string[] };
export const categories: string[] = [];
export const products: Product[] = [];
export const catSlug = (c: string) => c.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
