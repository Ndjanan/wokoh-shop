import { defineConfig } from 'astro/config';
export default defineConfig({ site: process.env.SITE_URL || 'https://maison-kalia.pages.dev', output: 'static', prefetch: { prefetchAll: true, defaultStrategy: 'hover' } });
