import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { disposeObject3D, removeAndDispose } from "./disposal";

describe("disposeObject3D", () => {
  it("disposes every geometry, material and texture once", () => {
    const texture = new THREE.Texture();
    const shared = new THREE.MeshStandardMaterial({ map: texture });
    const geoA = new THREE.BoxGeometry();
    const geoB = new THREE.SphereGeometry();
    const group = new THREE.Group();
    group.add(new THREE.Mesh(geoA, shared), new THREE.Mesh(geoB, shared));

    const counts = { geo: 0, mat: 0, tex: 0 };
    geoA.addEventListener("dispose", () => counts.geo++);
    geoB.addEventListener("dispose", () => counts.geo++);
    shared.addEventListener("dispose", () => counts.mat++);
    texture.addEventListener("dispose", () => counts.tex++);

    disposeObject3D(group);
    expect(counts).toEqual({ geo: 2, mat: 1, tex: 1 });
  });

  it("removeAndDispose takes the object out of the scene", () => {
    const scene = new THREE.Scene();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    let disposed = false;
    mesh.geometry.addEventListener("dispose", () => { disposed = true; });
    scene.add(mesh);
    removeAndDispose(mesh);
    expect(scene.children).not.toContain(mesh);
    expect(disposed).toBe(true);
  });
});
