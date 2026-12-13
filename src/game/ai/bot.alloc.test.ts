import { describe, expect, it, vi } from "vitest";

// Count every Vector3 that bot.ts creates (clone() goes through the constructor too).
const created = vi.hoisted(() => ({ count: 0 }));
vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>();
  class CountingVector3 extends actual.Vector3 {
    constructor(x?: number, y?: number, z?: number) {
      super(x, y, z);
      created.count++;
    }
  }
  return { ...actual, Vector3: CountingVector3 };
});

import * as THREE from "three";
import type { World } from "../world";
import { BotManager } from "./bot";

describe("bot update allocations (BUG-032)", () => {
  it("allocates no vectors per tick while bots see, chase and shoot", () => {
    const world = {
      lineOfSight: () => true,
      moveCircle: (pos: THREE.Vector3, dx: number, dz: number) => { pos.x += dx; pos.z += dz; },
    } as unknown as World;
    const manager = new BotManager(new THREE.Scene(), world, new THREE.Raycaster(), {
      onBotFire: () => {},
      onBotKilled: () => {},
    });
    for (let i = 0; i < 7; i++) manager.spawnBot(100 + i, "defenders", "expert", "entry", { x: i, z: 0 });
    const player = new THREE.Vector3(0, 0, 6);
    for (let i = 0; i < 30; i++) manager.update(1 / 60, player, true); // warm up into engaging

    created.count = 0;
    for (let i = 0; i < 60; i++) manager.update(1 / 60, player, true);
    expect(created.count).toBe(0);
  });
});
