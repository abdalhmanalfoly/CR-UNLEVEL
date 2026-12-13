import { describe, expect, it } from "vitest";
import { eyePosition, viewDirection } from "./aim";
import { GAME } from "../config";
import { rayBlockDistance } from "../../shared/hitscan";

describe("shot origin matches the camera (BUG-022)", () => {
  it("starts shots at eye height above the feet", () => {
    const eye = eyePosition({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 2 });
    expect(eye).toEqual({ x: 1, y: GAME.PLAYER_EYE_HEIGHT, z: 2 });
  });

  it("a shot aimed over a 1.25 m barrier at a head clears the barrier", () => {
    const feet = { x: 0, y: 0, z: -7 };
    const head = { x: 0, y: 1.82, z: -11 };
    const eye = eyePosition({ x: 0, y: 0, z: 0 }, feet);
    const dx = head.x - eye.x, dy = head.y - eye.y, dz = head.z - eye.z;
    const dist = Math.hypot(dx, dy, dz);
    const pitch = Math.asin(dy / dist);
    const yaw = Math.atan2(-dx, -dz);
    const dir = viewDirection({ x: 0, y: 0, z: 0 }, yaw, pitch);
    const barrier = [{ x: 0, z: -9, w: 4, d: 0.4, h: 1.25 }];
    expect(rayBlockDistance(eye, dir, barrier, dist)).toBe(Infinity);
    // The old origin (about 1.65 m below the camera) would have hit the barrier.
    const low = { x: eye.x, y: eye.y - 1.65, z: eye.z };
    const ldx = head.x - low.x, ldy = head.y - low.y, ldz = head.z - low.z;
    const ld = Math.hypot(ldx, ldy, ldz);
    const lowHit = rayBlockDistance(low, { x: ldx / ld, y: ldy / ld, z: ldz / ld }, barrier, ld);
    expect(lowHit).toBeLessThan(ld);
  });
});
