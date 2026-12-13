import { describe, expect, it } from "vitest";
import { ReloadTimer, WeaponSystem } from "./weapons";
import { WEAPONS } from "../config";
import { triggerFires } from "../../shared/firing";

function firedPistol(): WeaponSystem {
  const ws = new WeaponSystem();
  for (let i = 0; i < 5; i++) ws.consumeAmmo();
  return ws;
}

describe("timed reload (BUG-024)", () => {
  it("leaves the magazine alone until the reload time has passed", () => {
    const ws = firedPistol();
    const before = ws.getCurrentAmmo().magazine;
    const timer = new ReloadTimer();
    expect(timer.start(ws, WEAPONS.pistol.reload)).toBe(true);
    expect(ws.getCurrentAmmo().magazine).toBe(before);
    expect(timer.update(ws, WEAPONS.pistol.reload / 2)).toBe(false);
    expect(ws.getCurrentAmmo().magazine).toBe(before);
    expect(timer.update(ws, WEAPONS.pistol.reload)).toBe(true);
    expect(ws.getCurrentAmmo().magazine).toBe(WEAPONS.pistol.magazine);
    expect(timer.active).toBe(false);
  });

  it("cancelling mid-reload (switching weapons) refills nothing", () => {
    const ws = firedPistol();
    const before = { ...ws.getCurrentAmmo() };
    const timer = new ReloadTimer();
    timer.start(ws, WEAPONS.pistol.reload);
    timer.cancel();
    expect(timer.update(ws, 10)).toBe(false);
    expect(ws.getCurrentAmmo()).toEqual(before);
  });

  it("does not start with a full magazine", () => {
    const ws = new WeaponSystem();
    expect(new ReloadTimer().start(ws, 1)).toBe(false);
  });
});

describe("semi-automatic trigger rule (BUG-024)", () => {
  it("fires a semi-automatic weapon once per press", () => {
    const held = [true, true, true, false, true];
    let was = false;
    let shots = 0;
    for (const now of held) { if (triggerFires(false, now, was)) shots++; was = now; }
    expect(shots).toBe(2);
  });

  it("keeps firing an automatic weapon while held", () => {
    let was = false;
    let shots = 0;
    for (const now of [true, true, true]) { if (triggerFires(true, now, was)) shots++; was = now; }
    expect(shots).toBe(3);
  });
});
