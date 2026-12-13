import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // The package's "main" is a CommonJS file inside a "type": "module" package, which Node
      // refuses to load. Point tests at its self-contained ES build (the one Vite uses in the app).
      "@dimforge/rapier3d-compat": fileURLToPath(
        new URL("./node_modules/@dimforge/rapier3d-compat/rapier.es.js", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    testTimeout: 15000,
  },
});
