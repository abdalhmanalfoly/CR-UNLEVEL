import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { World } from "../world";
import { BotManager } from "./bot";

/** A stand-in for World: an open field, or a wall that blocks every line of sight. */
function fakeWorld(clearSight: boolean): World {
  return {
    lineOfSight: () => clearSight,
    moveCircle: (pos: THREE.Vector3, dx: number, dz: number) => { pos.x += dx; pos.z += dz; },
  } as unknown as World;
}

function makeManager(clearSight: boolean) {
  let fired = 0;
  let killed = 0;
  const manager = new BotManager(new THREE.Scene(), fakeWorld(clearSight), new THREE.Raycaster(), {
    onBotFire: () => { fired++; },
    onBotKilled: () => { killed++; },
  });
  return { manager, fired: () => fired, killed: () => killed };
}

describe("bot manager (BUG-014)", () => {
  it("bots spawned for a new round with reused ids can still be killed", () => {
    const { manager } = makeManager(true);
    for (let i = 0; i < 4; i++) manager.spawnBot(100 + i, "defenders", "easy", "entry", { x: i, z: 0 });
    for (let i = 0; i < 4; i++) expect(manager.damageBot(100 + i, 999, false)).toBe(true);
    expect(manager.getShootableTargets()).toHaveLength(0);

    manager.dispose();
    for (let i = 0; i < 6; i++) manager.spawnBot(100 + i, "defenders", "normal", "entry", { x: i, z: 0 });
    expect(manager.getShootableTargets()).toHaveLength(6);
    for (let i = 0; i < 6; i++) expect(manager.damageBot(100 + i, 999, false)).toBe(true);
    expect(manager.getAliveCount()).toBe(0);
  });

  it("does not see or shoot the player through a wall", () => {
    const { manager, fired } = makeManager(false);
    manager.spawnBot(100, "defenders", "expert", "entry", { x: 0, z: 0 });
    const player = new THREE.Vector3(0, 0, 5); // straight ahead, 5 m away
    for (let i = 0; i < 300; i++) manager.update(1 / 60, player, true);
    expect(fired()).toBe(0);
  });

  it("sees and shoots the player in the open, then pauses to reload", () => {
    const { manager, fired } = makeManager(true);
    const bot = manager.spawnBot(100, "defenders", "expert", "entry", { x: 0, z: 0 }, "pistol");
    const player = new THREE.Vector3(0, 0, 5);
    for (let i = 0; i < 600 && bot.currentState !== "reloading"; i++) manager.update(1 / 60, player, true);
    expect(fired()).toBeGreaterThan(0);
    expect(bot.currentState).toBe("reloading");
    const shotsBeforeReload = fired();
    manager.update(1 / 60, player, true);
    expect(bot.currentState).toBe("reloading"); // not instant
    expect(fired()).toBe(shotsBeforeReload);
  });

  it("walks at its configured speed", () => {
    const { manager } = makeManager(false);
    const bot = manager.spawnBot(100, "defenders", "easy", "entry", { x: 0, z: 0 });
    // After 4 s idle the bot patrols toward its target (the origin); start it 20 m away.
    bot.positionVec.set(20, 0, 0);
    for (let i = 0; i < 60 * 5; i++) manager.update(1 / 60, new THREE.Vector3(100, 0, 100), true);
    // About 1 s of patrol at half of 4.5 m/s: clearly moving, not 0.036 cm/s.
    expect(20 - bot.positionVec.x).toBeGreaterThan(1.5);
  });
});
