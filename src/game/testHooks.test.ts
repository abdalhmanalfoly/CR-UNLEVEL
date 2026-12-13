import { describe, expect, it } from "vitest";
import { testHooksEnabled } from "./testHooks";

describe("test hooks (BUG-039)", () => {
  it("are off in a production build with default flags", () => {
    expect(testHooksEnabled({ DEV: false })).toBe(false);
    expect(testHooksEnabled({ DEV: false, VITE_E2E_HOOKS: "false" })).toBe(false);
    expect(testHooksEnabled({ DEV: false, VITE_E2E_HOOKS: "1" })).toBe(false);
  });

  it("are on in the dev server and in e2e builds", () => {
    expect(testHooksEnabled({ DEV: true })).toBe(true);
    expect(testHooksEnabled({ DEV: false, VITE_E2E_HOOKS: "true" })).toBe(true);
  });
});
