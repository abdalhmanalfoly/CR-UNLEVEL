/**
 * hitscan.ts — Server-side shot geometry. Positions are at foot level (y = 0 on the ground);
 * the eye is GAME.PLAYER_EYE_HEIGHT above the feet.
 */

export interface Vec3 { x: number; y: number; z: number }
export interface Block { x: number; z: number; w: number; d: number; h: number }

/** Hitbox of a standing player, relative to the feet: a head sphere above a body capsule. */
export const HEAD_CENTER_Y = 1.55;
export const HEAD_RADIUS = 0.23;
export const BODY_BOTTOM_Y = 0.3;
export const BODY_TOP_Y = 1.35;
export const BODY_RADIUS = 0.35;

/** Distance along a unit ray to the first map block it enters, or Infinity (slab method). */
export function rayBlockDistance(origin: Vec3, dir: Vec3, blocks: readonly Block[], maxDist: number): number {
  let best = Infinity;
  for (const b of blocks) {
    const min = [b.x - b.w / 2, 0, b.z - b.d / 2];
    const max = [b.x + b.w / 2, b.h, b.z + b.d / 2];
    const o = [origin.x, origin.y, origin.z];
    const d = [dir.x, dir.y, dir.z];
    let tMin = 0;
    let tMax = maxDist;
    let hit = true;
    for (let i = 0; i < 3; i++) {
      if (Math.abs(d[i]) < 1e-9) {
        if (o[i] < min[i] || o[i] > max[i]) { hit = false; break; }
        continue;
      }
      let t1 = (min[i] - o[i]) / d[i];
      let t2 = (max[i] - o[i]) / d[i];
      if (t1 > t2) [t1, t2] = [t2, t1];
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) { hit = false; break; }
    }
    if (hit && tMin < best) best = tMin;
  }
  return best;
}

/** Distance along a unit ray to a sphere, or Infinity. */
export function raySphereDistance(origin: Vec3, dir: Vec3, center: Vec3, radius: number): number {
  const ox = origin.x - center.x, oy = origin.y - center.y, oz = origin.z - center.z;
  const b = ox * dir.x + oy * dir.y + oz * dir.z;
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return Infinity;
  const s = Math.sqrt(disc);
  const t = -b - s >= 0 ? -b - s : -b + s;
  return t >= 0 ? t : Infinity;
}

/** Distance along a unit ray to an upright capsule (segment from yBottom to yTop on x/z), or Infinity. */
export function rayVerticalCapsuleDistance(origin: Vec3, dir: Vec3, x: number, z: number, yBottom: number, yTop: number, radius: number): number {
  let best = Infinity;
  // Cylinder side.
  const ox = origin.x - x, oz = origin.z - z;
  const a = dir.x * dir.x + dir.z * dir.z;
  if (a > 1e-12) {
    const b = ox * dir.x + oz * dir.z;
    const c = ox * ox + oz * oz - radius * radius;
    const disc = b * b - a * c;
    if (disc >= 0) {
      const s = Math.sqrt(disc);
      for (const t of [(-b - s) / a, (-b + s) / a]) {
        if (t < 0) continue;
        const y = origin.y + dir.y * t;
        if (y >= yBottom && y <= yTop) { best = Math.min(best, t); break; }
      }
    }
  }
  // End caps.
  best = Math.min(best, raySphereDistance(origin, dir, { x, y: yBottom, z }, radius));
  best = Math.min(best, raySphereDistance(origin, dir, { x, y: yTop, z }, radius));
  return best;
}

/** Where a ray first hits a player standing with feet at `feet`: head, body, or nothing. */
export function rayPlayerHit(origin: Vec3, dir: Vec3, feet: Vec3): { distance: number; headshot: boolean } | null {
  const head = raySphereDistance(origin, dir, { x: feet.x, y: feet.y + HEAD_CENTER_Y, z: feet.z }, HEAD_RADIUS);
  // The capsule's rounded ends make it span exactly BODY_BOTTOM_Y..BODY_TOP_Y.
  const body = rayVerticalCapsuleDistance(origin, dir, feet.x, feet.z, feet.y + BODY_BOTTOM_Y + BODY_RADIUS, feet.y + BODY_TOP_Y - BODY_RADIUS, BODY_RADIUS);
  if (head === Infinity && body === Infinity) return null;
  return head <= body ? { distance: head, headshot: true } : { distance: body, headshot: false };
}
