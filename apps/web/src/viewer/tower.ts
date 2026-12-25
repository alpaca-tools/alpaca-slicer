/** The prime tower as a see-through block, before it is sliced. It can be dragged. */
import * as THREE from 'three';
import type { Tower } from '../engine/tower.ts';

export class TowerView {
  readonly object = new THREE.Group();
  private shown: Tower | null = null;
  private body = new THREE.MeshStandardMaterial({
    transparent: true,
    opacity: 0.62,
    roughness: 0.7,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  private brim = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  private colors = '';

  constructor() {
    this.object.visible = false;
  }

  set(tower: Tower | null, colors: string[]) {
    this.object.visible = !!tower;
    if (!tower) return;
    this.move(0, 0, tower);
    const key = `${colors.join()}|${tower.fits}`;
    if (tower === this.shown && key === this.colors) return;
    this.shown = tower;
    this.colors = key;
    this.clear();
    const shape = (points: Array<[number, number]>) =>
      new THREE.Shape(points.map((p) => new THREE.Vector2(p[0], p[1])));
    // One slab per filament, as each layer of the tower takes a bit of all of them.
    const slab = tower.height / colors.length;
    colors.forEach((color, i) => {
      const material = this.body.clone();
      material.color.set(tower.fits ? color : '#d3202a');
      const geometry = new THREE.ExtrudeGeometry(shape(tower.body), {
        depth: slab,
        bevelEnabled: false,
      });
      geometry.translate(0, 0, slab * i);
      this.object.add(new THREE.Mesh(geometry, material));
    });
    this.brim.color.set(tower.fits ? colors[0] : '#d3202a');
    const brim = new THREE.Mesh(new THREE.ShapeGeometry(shape(tower.ground)), this.brim);
    brim.position.z = 0.1;
    this.object.add(brim);
  }

  move(dx: number, dy: number, tower = this.shown) {
    if (tower) this.object.position.set(tower.position[0] + dx, tower.position[1] + dy, 0);
  }

  private clear() {
    for (const m of this.object.children as THREE.Mesh[]) {
      m.geometry.dispose();
      if (m.material !== this.brim) (m.material as THREE.Material).dispose();
    }
    this.object.clear();
  }

  dispose() {
    this.clear();
    this.body.dispose();
    this.brim.dispose();
  }
}
