/** Objects as three.js draws them; shared by the main view and the pictures for the printer. */
import { multiply, type PartType } from '@alpaca/formats';
import * as THREE from 'three';
import { getMesh, itemMatrix } from '../project/meshes.ts';
import type { Item, Part, Project } from '../project/types.ts';

const geometries = new Map<string, THREE.BufferGeometry>();
export function geometryOf(mesh: string): THREE.BufferGeometry {
  let g = geometries.get(mesh);
  if (!g) {
    const { positions, indices } = getMesh(mesh);
    g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setIndex(new THREE.BufferAttribute(indices, 1));
    geometries.set(mesh, g);
  }
  return g;
}

/** 0-based filament of a part. */
export const slotOf = (item: Item, part: Part): number =>
  Math.max(0, Number(part.settings.extruder || item.settings.extruder || 1) - 1);

export const colorOf = (project: Project, item: Item, part: Part): string =>
  (project.filaments[slotOf(item, part)] ?? project.filaments[0])?.color ?? '#9e9e9e';

const HELPERS: Record<Exclude<PartType, 'part'>, string> = {
  negative: '#8f95a8',
  modifier: '#e0b63c',
  support_blocker: '#e2504a',
  support_enforcer: '#3d7bea',
};

const materials = new Map<string, THREE.MeshStandardMaterial>();
/** Very dark filament is lifted a little, or its shape would vanish. */
export function materialFor(
  color: string,
  type: PartType,
  state: '' | 'outside' | 'skipped' | 'ghost',
) {
  const key = `${type === 'part' ? color : type}|${state}`;
  let m = materials.get(key);
  if (m) return m;
  const helper = type !== 'part';
  m = new THREE.MeshStandardMaterial({
    color: new THREE.Color(helper ? HELPERS[type] : color),
    flatShading: true,
    roughness: 0.52,
    metalness: 0,
    side: THREE.DoubleSide,
    transparent: helper || state === 'skipped' || state === 'ghost',
    opacity: helper ? 0.3 : state === 'skipped' ? 0.28 : state === 'ghost' ? 0.14 : 1,
    depthWrite: !helper && state !== 'ghost' && state !== 'skipped',
  });
  if (!helper) {
    const hsl = { h: 0, s: 0, l: 0 };
    m.color.getHSL(hsl, THREE.SRGBColorSpace);
    if (hsl.l < 0.16) m.color.setHSL(hsl.h, hsl.s, 0.16, THREE.SRGBColorSpace);
  }
  if (state === 'outside') {
    m.emissive.set('#d3202a');
    m.emissiveIntensity = 0.55;
  }
  materials.set(key, m);
  return m;
}

export const partMatrix = (item: Item, part: Part): THREE.Matrix4 =>
  new THREE.Matrix4().fromArray(multiply(itemMatrix(item), part.matrix));

export function addLights(scene: THREE.Scene, camera: THREE.Camera) {
  scene.add(new THREE.HemisphereLight('#ffffff', '#8d8aa3', 1.55));
  const key = new THREE.DirectionalLight('#ffffff', 2.1);
  key.position.set(-0.5, 0.75, 1);
  const rim = new THREE.DirectionalLight('#dfe6ff', 0.7);
  rim.position.set(1, -0.1, 0.4);
  // The light comes over the viewer's shoulder, so that no side is ever black.
  const rig = new THREE.Group();
  rig.add(key, key.target, rim, rim.target);
  camera.add(rig);
  scene.add(camera);
}
