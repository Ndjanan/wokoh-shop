import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({ test: { include: ['tests/scripts/**/*.test.ts'], root: fileURLToPath(new URL('../..', import.meta.url)), environment: 'node' } });
