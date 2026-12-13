/**
 * movement.ts — Movement math shared by the browser client and the multiplayer server,
 * so both move a player the same way for the same input.
 *
 * Frame: yaw 0 looks down -Z. Forward = (-sin yaw, -cos yaw), right = (cos yaw, -sin yaw).
 * moveZ = +1 is forward (W), moveX = +1 is right (D).
 */

export interface AxisBox { x: number; z: number; w: number; d: number }

/** Clamps the input to the unit circle so diagonals are not faster than straight lines. */
export function normalizeMoveInput(moveX: number, moveZ: number): { nx: number; nz: number } {
  const mag = Math.hypot(moveX, moveZ);
  const scale = mag > 1 ? 1 / mag : 1;
  return { nx: moveX * scale, nz: moveZ * scale };
}

/** World-space velocity direction (length ≤ 1) for the given input and yaw. */
export function moveDirection(yaw: number, moveX: number, moveZ: number): { x: number; z: number } {
  const { nx, nz } = normalizeMoveInput(moveX, moveZ);
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const rx = Math.cos(yaw), rz = -Math.sin(yaw);
  return { x: rx * nx + fx * nz, z: rz * nx + fz * nz };
}

/**
 * Moves a circle of `radius` by (dx, dz), one axis at a time, stopping at the edge of any
 * box it would enter (the same sliding rule the client's World.moveCircle uses), then keeps
 * it inside the map bounds.
 */
export function moveCircleAgainstBoxes(
  pos: { x: number; z: number },
  dx: number,
  dz: number,
  radius: number,
  boxes: readonly AxisBox[],
  mapHalfX: number,
  mapHalfZ: number,
): void {
  pos.x += dx;
  for (const b of boxes) {
    const minX = b.x - b.w / 2, maxX = b.x + b.w / 2, minZ = b.z - b.d / 2, maxZ = b.z + b.d / 2;
    if (pos.z + radius <= minZ || pos.z - radius >= maxZ) continue;
    if (pos.x + radius > minX && pos.x - radius < maxX) pos.x = dx > 0 ? minX - radius : maxX + radius;
  }
  pos.z += dz;
  for (const b of boxes) {
    const minX = b.x - b.w / 2, maxX = b.x + b.w / 2, minZ = b.z - b.d / 2, maxZ = b.z + b.d / 2;
    if (pos.x + radius <= minX || pos.x - radius >= maxX) continue;
    if (pos.z + radius > minZ && pos.z - radius < maxZ) pos.z = dz > 0 ? minZ - radius : maxZ + radius;
  }
  pos.x = Math.max(-mapHalfX + radius, Math.min(mapHalfX - radius, pos.x));
  pos.z = Math.max(-mapHalfZ + radius, Math.min(mapHalfZ - radius, pos.z));
}
