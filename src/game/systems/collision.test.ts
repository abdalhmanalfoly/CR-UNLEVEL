import { afterEach, describe, expect, it } from "vitest";
import {
  addStaticWorldColliders,
  createPlayerCapsuleAsync,
  disposePhysics,
  getPlayerPosition,
  initPhysics,
  isPlayerGrounded,
  jumpPlayer,
  stepPhysics,
} from "./collision";

const RADIUS = 0.38;
const HEIGHT = 1.68;

async function setup(y: number): Promise<void> {
  expect(await initPhysics()).toBe(true);
  addStaticWorldColliders([], 20, 20);
  await createPlayerCapsuleAsync({ x: 0, y, z: 0 }, RADIUS, HEIGHT);
}

function step(seconds: number, eachFrame?: () => void): void {
  const frames = Math.round(seconds * 60);
  for (let i = 0; i < frames; i++) {
    eachFrame?.();
    stepPhysics(1 / 60);
  }
}

describe("player capsule (BUG-011)", () => {
  afterEach(() => disposePhysics());

  it("is not grounded in mid-air and lands with its feet on the floor", async () => {
    await setup(10);
    expect(isPlayerGrounded()).toBe(false);
    step(3);
    expect(isPlayerGrounded()).toBe(true);
    // Feet rest on the ground slab at y = 0 (a 0.38 m radius capsule, not a 1.68 m one).
    expect(getPlayerPosition()!.y).toBeGreaterThan(-0.05);
    expect(getPlayerPosition()!.y).toBeLessThan(0.1);
  });

  it("cannot fly by holding jump", async () => {
    await setup(0.2);
    step(1);
    const startY = getPlayerPosition()!.y;
    let peak = startY;
    step(3, () => {
      jumpPlayer(6.5);
      peak = Math.max(peak, getPlayerPosition()!.y);
    });
    // v0² / (2g) with g = 26 is about 0.81 m.
    expect(peak).toBeLessThan(startY + 0.81 + 0.15);
  });
});
