import { describe, expect, it } from "vitest";
import { moveCircleAgainstBoxes, moveDirection } from "./movement";

/** The client's original basis (boot.ts): forward (-sin, -cos), right (cos, -sin). */
function clientDirection(yaw: number, mx: number, mz: number) {
  const mag = Math.hypot(mx, mz);
  const nx = mx / Math.max(1, mag), nz = mz / Math.max(1, mag);
  return { x: Math.cos(yaw) * nx - Math.sin(yaw) * nz, z: -Math.sin(yaw) * nx - Math.cos(yaw) * nz };
}

describe("shared movement (BUG-015)", () => {
  const inputs: Array<[string, number, number]> = [["W", 0, 1], ["A", -1, 0], ["S", 0, -1], ["D", 1, 0], ["W+D", 1, 1], ["S+A", -1, -1]];
  for (let k = 0; k < 8; k++) {
    const yaw = (k * Math.PI) / 4;
    for (const [name, mx, mz] of inputs) {
      it(`${name} at yaw ${k}π/4 matches the client`, () => {
        const a = moveDirection(yaw, mx, mz);
        const b = clientDirection(yaw, mx, mz);
        expect(a.x).toBeCloseTo(b.x, 5);
        expect(a.z).toBeCloseTo(b.z, 5);
        expect(Math.hypot(a.x, a.z)).toBeLessThanOrEqual(1 + 1e-9);
      });
    }
  }

  it("W at yaw 0 moves toward -Z and D toward +X", () => {
    expect(moveDirection(0, 0, 1).z).toBeCloseTo(-1);
    expect(moveDirection(0, 1, 0).x).toBeCloseTo(1);
  });

  it("stops at a wall instead of passing through it", () => {
    const pos = { x: 0, z: 0 };
    // Server steps are at most 5.4 m/s × 0.1 s; walk 5 m in such steps.
    for (let i = 0; i < 10; i++) moveCircleAgainstBoxes(pos, 0.5, 0, 0.38, [{ x: 2, z: 0, w: 1, d: 4 }], 20, 20);
    expect(pos.x).toBeCloseTo(1.5 - 0.38);
  });
});
