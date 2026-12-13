/**
 * collision.ts — Physics and collision.
 * Uses @dimforge/rapier3d-compat for the player capsule and ground detection.
 * Falls back to Three.js AABB collision for world geometry (from World).
 */

import * as RAPIER from "@dimforge/rapier3d-compat";

let world: RAPIER.World | null = null;
let playerBody: RAPIER.RigidBody | null = null;
let playerCollider: RAPIER.Collider | null = null;
/** WASM init runs at most once per page lifetime; every caller awaits the same promise. */
let wasmReady: Promise<void> | null = null;
/** Bumped on every dispose so an in-flight init started by an older session can tell it is stale. */
let generation = 0;

export function getPhysicsGeneration(): number {
  return generation;
}

function ensureWasm(): Promise<void> {
  if (!wasmReady) {
    // The compat build always uses the WASM embedded in the package (in browsers and in Node),
    // so no separate .wasm file is fetched or shipped.
    wasmReady = RAPIER.init()
      .catch((err) => {
        wasmReady = null; // allow a later retry
        throw err;
      });
  }
  return wasmReady;
}

/**
 * Creates the physics world. Returns false when the session was disposed while the WASM
 * module was loading (e.g. React StrictMode mount → unmount → mount), so callers must stop.
 */
export async function initPhysics(gravity = { x: 0, y: -26, z: 0 }): Promise<boolean> {
  if (world) return true;
  const gen = generation;
  await ensureWasm();
  if (gen !== generation) return false;
  if (world) return true;
  world = new RAPIER.World({ x: gravity.x, y: gravity.y, z: gravity.z });
  return true;
}

/**
 * Rapier's capsule is `capsule(halfHeight, radius)` where halfHeight is the half length of the
 * cylinder part only. Convert from a total standing height and radius. The collider is offset
 * upward so the body's translation stays at the player's feet (the camera adds the eye height).
 */
function capsuleHalfHeight(radius: number, height: number): number {
  return Math.max(0.05, (height - 2 * radius) / 2);
}

function playerCapsuleDesc(radius: number, height: number): RAPIER.ColliderDesc {
  return RAPIER.ColliderDesc.capsule(capsuleHalfHeight(radius, height), radius).setTranslation(0, height / 2, 0);
}

export async function createPlayerCapsuleAsync(
  position: { x: number; y: number; z: number },
  radius = 0.38,
  height = 1.68,
): Promise<void> {
  if (!world) return;
  const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
    .setTranslation(position.x, position.y, position.z)
    .setLinearDamping(0.5)
    .setAngularDamping(1.0)
    .lockRotations() // an upright player capsule must never tip over
    .setCanSleep(false);
  const body = world.createRigidBody(bodyDesc);
  const colliderDesc = playerCapsuleDesc(radius, height)
    .setDensity(1.0)
    .setFriction(0.6)
    .setRestitution(0.0);
  const collider = world.createCollider(colliderDesc, body);
  playerBody = body;
  playerCollider = collider;
}

export function createPlayerCapsule(
  position: { x: number; y: number; z: number },
  radius = 0.38,
  height = 1.68,
): void {
  if (!world) return;
  const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
    .setTranslation(position.x, position.y, position.z)
    .setLinearDamping(0.5)
    .setAngularDamping(1.0)
    .lockRotations() // an upright player capsule must never tip over
    .setCanSleep(false);
  const body = world.createRigidBody(bodyDesc);
  const colliderDesc = playerCapsuleDesc(radius, height)
    .setDensity(1.0)
    .setFriction(0.6)
    .setRestitution(0.0);
  const collider = world.createCollider(colliderDesc, body);
  playerBody = body;
  playerCollider = collider;
}

export function getPlayerPosition(): { x: number; y: number; z: number } | null {
  if (!playerBody) return null;
  const t = playerBody.translation();
  return { x: t.x, y: t.y, z: t.z };
}

export function setPlayerPosition(x: number, y: number, z: number): void {
  if (!playerBody) return;
  playerBody.setTranslation({ x, y, z }, true);
}

export function getPlayerVelocity(): { x: number; y: number; z: number } | null {
  if (!playerBody) return null;
  const v = playerBody.linvel();
  return { x: v.x, y: v.y, z: v.z };
}

export function setPlayerVelocity(x: number, y: number, z: number): void {
  if (!playerBody) return;
  playerBody.setLinvel({ x, y, z }, true);
}

export function applyPlayerImpulse(x: number, y: number, z: number): void {
  if (!playerBody) return;
  playerBody.applyImpulse({ x, y, z }, true);
}

export function isPlayerGrounded(): boolean {
  if (!playerCollider || !world) return false;
  if (!playerBody) return false;
  // Start just above the feet and look a short way down, ignoring the player's own collider
  // (a solid ray starting inside it would otherwise hit it at distance 0 every frame).
  const feet = playerBody.translation();
  const ray = new RAPIER.Ray(new RAPIER.Vector3(feet.x, feet.y + 0.05, feet.z), new RAPIER.Vector3(0, -1, 0));
  const hit = world.castRay(ray, 0.15, true, undefined, undefined, playerCollider, playerBody);
  return hit !== null;
}

export function movePlayer(vx: number, vy: number, vz: number): void {
  if (!playerBody) return;
  const current = playerBody.linvel();
  playerBody.setLinvel({ x: vx, y: current.y, z: vz }, true);
}

export function jumpPlayer(force: number): void {
  if (!playerBody) return;
  if (!isPlayerGrounded()) return;
  const current = playerBody.linvel();
  playerBody.setLinvel({ x: current.x, y: force, z: current.z }, true);
}

export function addWallCollider(
  x: number, y: number, z: number,
  halfWidth: number, halfHeight: number, halfDepth: number,
): RAPIER.Collider | null {
  if (!world) return null;
  const desc = RAPIER.ColliderDesc.cuboid(halfWidth, halfHeight, halfDepth)
    .setTranslation(x, y, z)
    .setFriction(0.6)
    .setRestitution(0.0);
  return world.createCollider(desc);
}

/**
 * Registers the static arena geometry with Rapier: a ground slab whose top face is y = 0,
 * one cuboid per map block, and tall invisible perimeter walls so the player can never
 * leave the playable area even by jumping on top of cover.
 */
export function addStaticWorldColliders(
  blocks: ReadonlyArray<{ x: number; z: number; w: number; d: number; h: number }>,
  mapHalfX: number,
  mapHalfZ: number,
): void {
  if (!world) return;
  // Ground: 100 x 100 m slab, 1 m thick, top surface at y = 0.
  addWallCollider(0, -0.5, 0, 50, 0.5, 50);
  for (const b of blocks) {
    addWallCollider(b.x, b.h / 2, b.z, b.w / 2, b.h / 2, b.d / 2);
  }
  // Perimeter boundary walls, 10 m tall, just outside the playable rectangle.
  const t = 0.5;
  const h = 5;
  addWallCollider(-mapHalfX - t, h, 0, t, h, mapHalfZ + 2 * t);
  addWallCollider(mapHalfX + t, h, 0, t, h, mapHalfZ + 2 * t);
  addWallCollider(0, h, -mapHalfZ - t, mapHalfX + 2 * t, h, t);
  addWallCollider(0, h, mapHalfZ + t, mapHalfX + 2 * t, h, t);
}

export function addCapsuleCollider(
  x: number, y: number, z: number,
  radius: number, height: number,
): RAPIER.Collider | null {
  if (!world) return null;
  const desc = RAPIER.ColliderDesc.capsule(capsuleHalfHeight(radius, height), radius)
    .setTranslation(x, y, z)
    .setFriction(0.6)
    .setRestitution(0.0);
  return world.createCollider(desc);
}

export function raycast(
  origin: { x: number; y: number; z: number },
  direction: { x: number; y: number; z: number },
  maxDistance: number,
): { hit: boolean; distance: number; position: { x: number; y: number; z: number } } | null {
  if (!world) return null;
  const ray = new RAPIER.Ray(
    new RAPIER.Vector3(origin.x, origin.y, origin.z),
    new RAPIER.Vector3(direction.x, direction.y, direction.z),
  );
  // Rays fired from the player's eyes must not stop on the player's own capsule.
  const hit = world.castRay(ray, maxDistance, true, undefined, undefined, playerCollider ?? undefined, playerBody ?? undefined);
  if (!hit) return null;
  const hitPoint = ray.pointAt(hit.timeOfImpact);
  return {
    hit: true,
    distance: hit.timeOfImpact,
    position: { x: hitPoint.x, y: hitPoint.y, z: hitPoint.z },
  };
}

export function stepPhysics(dt: number): void {
  if (!world) return;
  world.timestep = dt;
  world.step(undefined as any);
}

export function disposePhysics(): void {
  generation++;
  if (world) {
    try { world.free(); } catch { /* already freed */ }
  }
  world = null;
  playerBody = null;
  playerCollider = null;
}
