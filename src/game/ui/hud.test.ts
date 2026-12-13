import { describe, expect, it } from "vitest";
import { BOT_ROLE_LABELS, fallbackWeaponShape, killfeedEntry } from "./hud";

const ARABIC = /^[؀-ۿ ]+$/;
const HANGUL = /[가-힯]/;

describe("HUD helpers (BUG-034)", () => {
  it("draws the fallback pistol at handgun size, not sniper size", () => {
    const pistol = fallbackWeaponShape("pistol");
    const sniper = fallbackWeaponShape("sniper");
    expect(pistol.body[2]).toBeLessThan(0.3);
    expect(pistol.body[2]).toBeLessThan(sniper.body[2]);
    expect(Math.abs(pistol.barrelZ) + pistol.barrelLength / 2).toBeLessThan(0.3);
  });

  it("labels bot kills in Arabic", () => {
    for (const label of Object.values(BOT_ROLE_LABELS)) expect(label).toMatch(ARABIC);
    const entry = killfeedEntry(BOT_ROLE_LABELS.entry, 150);
    expect(entry.victim).toMatch(ARABIC);
    expect(entry.reward).toBe("+$150");
    expect(JSON.stringify(entry)).not.toMatch(HANGUL);
  });
});
