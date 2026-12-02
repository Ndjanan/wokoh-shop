import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Servi sous /admin/ par le Worker unique du client (DASHBOARD_BASE=/admin/ posé par scripts/build-all.mjs)
  base: process.env.DASHBOARD_BASE || "/",
  // fs.allow : le dashboard lit les contrats partagés (packages/shared) situés hors de son dossier
  server: { port: 5173, fs: { allow: ["../.."] } },
  build: { target: "es2020", chunkSizeWarningLimit: 600 },
  test: { environment: "jsdom", setupFiles: ["./src/test/setup.ts"], css: false, restoreMocks: true }
});
