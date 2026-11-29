import { abs } from '../lib/utils';
export const GET = () => new Response(`User-agent: *\nAllow: /\nSitemap: ${abs('/sitemap.xml')}\n`);
