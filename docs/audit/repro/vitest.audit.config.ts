// Audit-only vitest config. Isolated from the project's vitest.config.ts.
// Run from repo root:  npx vitest run --config docs/audit/repro/vitest.audit.config.ts
import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  root: path.resolve(__dirname, "../../.."),
  resolve: { alias: { "@": path.resolve(__dirname, "../../../src") } },
  test: {
    environment: "node",
    include: ["docs/audit/repro/**/*.repro.ts"],
    testTimeout: 60000,
    hookTimeout: 60000,
    fileParallelism: false,
    reporters: ["verbose"],
    server: {
      deps: {
        inline: ["@dimforge/rapier3d-compat"],
      },
    },
  },
});
