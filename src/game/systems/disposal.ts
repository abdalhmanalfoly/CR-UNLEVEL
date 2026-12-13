import * as THREE from "three";

/**
 * Frees the GPU resources (geometries, materials and their textures) held by an
 * object tree. Each resource is disposed once even when several meshes share it.
 * Call this only for objects whose resources are not shared with anything that stays
 * in the scene.
 */
export function disposeObject3D(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((obj) => {
    const renderable = obj as THREE.Object3D & { geometry?: THREE.BufferGeometry; material?: THREE.Material | THREE.Material[] };
    if (renderable.geometry instanceof THREE.BufferGeometry) geometries.add(renderable.geometry);
    const mats = renderable.material ? (Array.isArray(renderable.material) ? renderable.material : [renderable.material]) : [];
    for (const mat of mats) if (mat instanceof THREE.Material) materials.add(mat);
  });
  for (const geometry of geometries) geometry.dispose();
  for (const mat of materials) {
    for (const value of Object.values(mat)) if (value instanceof THREE.Texture) value.dispose();
    mat.dispose();
  }
}

/** Removes an object from its parent and frees its GPU resources. */
export function removeAndDispose(obj: THREE.Object3D): void {
  obj.removeFromParent();
  disposeObject3D(obj);
}
