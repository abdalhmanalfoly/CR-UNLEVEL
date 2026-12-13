import { GAME } from "../config";

export type Vec3Like = { x: number; y: number; z: number };

/** Small lift above the floor so a spawned capsule starts just clear of the ground slab. */
export const SPAWN_CLEARANCE = 0.02;

/**
 * Where a hitscan shot starts: the player's eye, which is also where the camera sits.
 * `feet` is the physics body translation (the bottom of the capsule, see collision.ts).
 */
export function eyePosition<T extends Vec3Like>(out: T, feet: Vec3Like): T {
  out.x = feet.x;
  out.y = feet.y + GAME.PLAYER_EYE_HEIGHT;
  out.z = feet.z;
  return out;
}

/** Unit view direction for a yaw/pitch pair, matching the camera's "YXZ" rotation order. */
export function viewDirection<T extends Vec3Like>(out: T, yaw: number, pitch: number): T {
  const cp = Math.cos(pitch);
  out.x = -Math.sin(yaw) * cp;
  out.y = Math.sin(pitch);
  out.z = -Math.cos(yaw) * cp;
  return out;
}
