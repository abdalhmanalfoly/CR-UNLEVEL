import { defineConfig, devices } from "@playwright/test";

/** Port the test multiplayer server listens on (kept apart from the dev default 3001). */
const E2E_SERVER_PORT = 31339;

export default defineConfig({
  testDir: "./tests",
  testMatch: /\.e2e\.ts$/,
  fullyParallel: false,
  timeout: 60000,
  expect: { timeout: 15000 },
  use: {
    baseURL: "http://localhost:3000",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: devices["Desktop Chrome"] }],
  webServer: [
    {
      // Environment goes through `env` (not `bash -c 'PORT=…'`) so this also starts on Windows.
      command: "npx tsx server/index.ts",
      port: E2E_SERVER_PORT,
      timeout: 180000,
      reuseExistingServer: !process.env.CI,
      env: {
        PORT: String(E2E_SERVER_PORT),
        CLIENT_ORIGIN: "http://localhost:3000,http://127.0.0.1:3000",
        // Short phases so the suite reaches the live round quickly.
        SANDLINE_BUY_SECONDS: "1",
        SANDLINE_FREEZE_SECONDS: "0.2",
      },
    },
    {
      // Preview serves dist/, so build first; vite preview fails on a missing build.
      command: "npm run build:e2e && npx vite preview --port 3000 --strictPort",
      port: 3000,
      timeout: 300000,
      reuseExistingServer: !process.env.CI,
    },
  ],
});
