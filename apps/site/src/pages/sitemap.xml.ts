import { products } from '../lib/store';
import { abs } from '../lib/utils';
export function GET() {
  const urls = ['/', '/boutique/', '/a-propos/', '/contact/', '/faq/', '/cgv/', '/confidentialite/', ...products.map((p) => `/produits/${p.slug}/`)];
  const body = `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${abs(u)}</loc></url>`).join('')}</urlset>`;
  return new Response(body, { headers: { 'Content-Type': 'application/xml' } });
}
