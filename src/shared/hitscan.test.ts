import { describe, expect, it } from "vitest";
import { MAP_BLOCKS } from "../game/config";
import { rayBlockDistance, rayPlayerHit } from "./hitscan";

const EYE = 1.62;

function aim(from: { x: number; z: number }, to: { x: number; y: number; z: number }) {
  const o = { x: from.x, y: EYE, z: from.z };
  const d = { x: to.x - o.x, y: to.y - o.y, z: to.z - o.z };
  const len = Math.hypot(d.x, d.y, d.z);
  return { o, dir: { x: d.x / len, y: d.y / len, z: d.z / len } };
}

describe("server hitscan (BUG-016)", () => {
  it("a level shot at head height is a headshot", () => {
    const { o, dir } = aim({ x: 0, z: 0 }, { x: 0, y: 1.55, z: -10 });
    const hit = rayPlayerHit(o, dir, { x: 0, y: 0, z: -10 });
    expect(hit?.headshot).toBe(true);
  });

  it("a shot at the chest hits the body", () => {
    const { o, dir } = aim({ x: 0, z: 0 }, { x: 0, y: 1.0, z: -10 });
    const hit = rayPlayerHit(o, dir, { x: 0, y: 0, z: -10 });
    expect(hit).not.toBeNull();
    expect(hit?.headshot).toBe(false);
  });

  it("a horizontal point-blank knife swing at 1.2 m connects", () => {
    const hit = rayPlayerHit({ x: 0, y: EYE, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: -1.2 });
    expect(hit).not.toBeNull();
    expect(hit!.distance).toBeLessThan(1.8);
  });

  it("aiming 3 m to the side of a target 50 m away misses", () => {
    const { o, dir } = aim({ x: 0, z: 0 }, { x: 3, y: 1.0, z: -50 });
    expect(rayPlayerHit(o, dir, { x: 0, y: 0, z: -50 })).toBeNull();
  });

  it("the interior wall at x = -8 blocks a shot across it", () => {
    const { o, dir } = aim({ x: -12, z: -4 }, { x: -4, y: 1.0, z: -4 });
    const wall = rayBlockDistance(o, dir, MAP_BLOCKS, 100);
    const target = rayPlayerHit(o, dir, { x: -4, y: 0, z: -4 })!;
    expect(wall).toBeLessThan(target.distance);
  });
});
