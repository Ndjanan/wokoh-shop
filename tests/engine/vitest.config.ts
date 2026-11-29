import { defineConfig } from "vitest/config";

// Lancer depuis la racine du dépôt :  npx vitest run --config tests/engine/vitest.config.ts
export default defineConfig({
  test: { include: ["tests/engine/**/*.test.ts"], environment: "node" }
});
