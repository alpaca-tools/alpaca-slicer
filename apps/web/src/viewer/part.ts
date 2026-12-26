/** A part on the screen: its mesh, and the paint on top of it. */
import * as THREE from 'three';
import { type Block, type Coat, shapesOf } from '../paint/coat.ts';
import { firstHit } from '../paint/surface.ts';
import { getMesh } from '../project/meshes.ts';
import type { Part } from '../project/types.ts';
import { geometryOf, materialFor, type Style } from './model.ts';

const inverse = new THREE.Matrix4();
const local = new THREE.Ray();

/** Finds the triangle under the pointer fast, however many there are. */
class Solid extends THREE.Mesh<THREE.BufferGeometry, THREE.Material> {
  meshId = '';

  override raycast(caster: THREE.Raycaster, hits: THREE.Intersection[]) {
    if (!this.visible) return;
    local.copy(caster.ray).applyMatrix4(inverse.copy(this.matrixWorld).invert());
    const mesh = getMesh(this.meshId);
    const { origin: o, direction: d } = local;
    const hit = firstHit(mesh, [o.x, o.y, o.z], [d.x, d.y, d.z]);
    if (!hit) return;
    const point = o.clone().addScaledVector(d, hit.far).applyMatrix4(this.matrixWorld);
    const distance = caster.ray.origin.distanceTo(point);
    if (distance < caster.near || distance > caster.far) return;
    const [a, b, c] = [0, 1, 2].map((k) => mesh.indices[hit.facet * 3 + k]);
    const at = (v: number) => new THREE.Vector3().fromArray(mesh.positions, v * 3);
    const normal = new THREE.Triangle(at(a), at(b), at(c)).getNormal(new THREE.Vector3());
    const face = { a, b, c, normal, materialIndex: 0 };
    hits.push({ distance, point, object: this, face, faceIndex: hit.facet });
  }
}

/** How a part is shown: `inks` gives the colour for each state of its paint. */
export interface Dress extends Omit<Style, 'type' | 'level'> {
  coat: Coat;
  inks(state: number): string;
  /** Where parts share a place, the later one is printed, and seen. */
  rank?: number;
}

/** So many parts can lie over each other before it matters no more. */
const RANKS = 6;

export class PartView {
  readonly mesh: string;
  readonly object: Solid;
  private coat: Coat = [];
  /** The painted pieces of each block, one mesh for each state. */
  private drawn = new Map<Block, THREE.Mesh[]>();
  private dress: Dress = { color: '', look: '', coat: [], inks: () => '' };

  constructor(part: Part) {
    this.mesh = part.mesh;
    this.object = new Solid(geometryOf(part.mesh));
    this.object.meshId = part.mesh;
    this.object.matrixAutoUpdate = false;
    this.object.userData.part = part.id;
  }

  /** Where the part is in its object. */
  place(part: Part) {
    this.object.matrix.fromArray(part.matrix);
    this.object.matrixWorldNeedsUpdate = true;
  }

  show(part: Part, dress: Dress) {
    this.dress = dress;
    this.place(part);
    this.object.renderOrder = part.type === 'part' ? 0 : 1;
    this.object.material = this.material(part.type, dress.color, 0);
    for (const meshes of this.drawn.values()) for (const m of meshes) this.color(m);
    this.paint(dress.coat);
  }

  private material(type: Part['type'], color: string, over: 0 | 1) {
    const { look, half, layers, growing, marks, rank = 0 } = this.dress;
    const level = Math.min(rank, RANKS) * 2 + over;
    return materialFor({ color, type, look, half, layers, growing, marks, level });
  }

  private color(m: THREE.Mesh) {
    m.material = this.material('part', this.dress.inks(m.userData.state), 1);
  }

  /** Draws only the blocks that are new. */
  paint(coat: Coat) {
    if (coat === this.coat) return;
    this.coat = coat;
    const old = this.drawn;
    this.drawn = new Map();
    for (const block of coat) {
      if (!block?.shades.size) continue;
      let meshes = old.get(block);
      if (meshes) old.delete(block);
      else
        meshes = [...shapesOf(getMesh(this.mesh), block)].map(([state, positions]) => {
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
          const m = new THREE.Mesh(geometry);
          m.userData.state = state;
          m.matrixAutoUpdate = false;
          m.raycast = () => {};
          this.color(m);
          this.object.add(m);
          return m;
        });
      this.drawn.set(block, meshes);
    }
    for (const meshes of old.values()) this.drop(meshes);
  }

  private drop(meshes: THREE.Mesh[]) {
    for (const m of meshes) {
      this.object.remove(m);
      m.geometry.dispose();
    }
  }

  /** The geometry of the part itself is shared and stays. */
  dispose() {
    for (const meshes of this.drawn.values()) this.drop(meshes);
    this.drawn.clear();
    this.object.removeFromParent();
  }
}
