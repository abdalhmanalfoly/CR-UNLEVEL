/**
 * Browser automation hooks (window.__gameTest, window.__gameDebug, window.__networkClient)
 * can win rounds or end the match, so they are left out of production builds.
 * They are on in the dev server and in builds made with `npm run build:e2e`
 * (which loads `.env.e2e` and sets VITE_E2E_HOOKS=true).
 */
export interface HookEnv {
  DEV?: boolean;
  VITE_E2E_HOOKS?: string;
}

export function testHooksEnabled(env: HookEnv = import.meta.env as HookEnv): boolean {
  return env.DEV === true || env.VITE_E2E_HOOKS === "true";
}

/** Same rule, written so Vite can fold it to a constant and drop the hooks from production bundles. */
export const TEST_HOOKS_ENABLED: boolean = import.meta.env.DEV || import.meta.env.VITE_E2E_HOOKS === "true";
