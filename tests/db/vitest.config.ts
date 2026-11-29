import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  resolve: { alias: { '@template/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)) } },
  test: { include: ['tests/db/**/*.test.ts'], root: fileURLToPath(new URL('../..', import.meta.url)), environment: 'node', testTimeout: 30_000, fileParallelism: false }
});
