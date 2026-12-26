/** Objects as three.js draws them; shared by the main view and the pictures for the printer. */
import type { PaintLayer, PartType } from '@alpaca/formats';
import * as THREE from 'three';
import type { Config } from '../engine/types.ts';
import { eventsOn, heeded } from '../project/events.ts';
import { slotOf } from '../project/filaments.ts';
import { getMesh, partOnPlate } from '../project/meshes.ts';
import type { Item, Part, Project } from '../project/types.ts';
import { num } from '../settings/values.ts';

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

/** What the marks for supports and seams look like: wanted here, and not here. */
export const MARKS = ['#3d7bea', '#e2504a'];

export const colorOf = (project: Project, item: Item, part: Part): string =>
  (project.filaments[slotOf(item, part)] ?? project.filaments[0])?.color ?? '#9e9e9e';

/**
 * Where a plate goes on with other filaments: heights with their colours, to put after the colour of a
 * part, like `|10.2|#ffffff`.
 */
export function bandsOf(project: Project, plate: string, config: Config): string {
  const events = eventsOn(project, plate);
  if (!events.length) return '';
  const items = project.items.filter((i) => i.plate === plate && i.printable);
  // The engine knows an event by the top of the layer that it comes before.
  const layer = num(config.layer_height, 0, 0.2);
  return heeded(events, items, config)
    .filter((e) => e.type === 'tool_change')
    .map((e) => `|${e.z - layer}|${project.filaments[(e.extruder ?? 1) - 1]?.color ?? '#9e9e9e'}`)
    .join('');
}

/** The colour for each state of a layer of paint. */
export const inksOf =
  (project: Project, layer: PaintLayer) =>
  (state: number): string =>
    (layer === 'color' ? project.filaments[state - 1]?.color : MARKS[state - 1]) ?? '#9e9e9e';

const HELPERS: Record<Exclude<PartType, 'part'>, string> = {
  negative: '#8f95a8',
  modifier: '#e0b63c',
  support_blocker: MARKS[1],
  support_enforcer: MARKS[0],
};

/** Where the object stands, as far as it changes how it is drawn. */
export type Look = '' | 'outside' | 'skipped' | 'ghost';

/** Very dark filament is lifted a little, or its shape would vanish. */
function visible(color: string): THREE.Color {
  const c = new THREE.Color(color);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl, THREE.SRGBColorSpace);
  if (hsl.l < 0.16) c.setHSL(hsl.h, hsl.s, 0.16, THREE.SRGBColorSpace);
  return c;
}

/** Lets a material change its colour at certain heights over the plate. */
function addBands(m: THREE.Material, bands: string[]) {
  const value: THREE.Vector4[] = [];
  for (let i = 0; i + 1 < bands.length; i += 2) {
    const { r, g, b } = visible(bands[i + 1]);
    value.push(new THREE.Vector4(r, g, b, Number(bands[i])));
  }
  const count = value.length;
  if (!count) return;
  m.customProgramCacheKey = () => `bands ${count}`;
  m.onBeforeCompile = (shader) => {
    shader.uniforms.bands = { value };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vHeight;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvHeight = (modelMatrix * vec4(transformed, 1.0)).z;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying float vHeight;\nuniform vec4 bands[${count}];`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        for (int i = 0; i < ${count}; i++) if (vHeight > bands[i].w) diffuseColor.rgb = bands[i].rgb;`,
      );
  };
}

const materials = new Map<string, THREE.MeshStandardMaterial>();
/** `color` may have bands (see above) after it. `over` is for paint on a surface. */
export function materialFor(color: string, type: PartType, state: Look, over = false) {
  const key = `${type === 'part' ? color : type}|${state}|${over}`;
  let m = materials.get(key);
  if (m) return m;
  const helper = type !== 'part';
  const [base, ...bands] = color.split('|');
  m = new THREE.MeshStandardMaterial({
    color: helper ? new THREE.Color(HELPERS[type]) : visible(base),
    flatShading: true,
    roughness: 0.52,
    metalness: 0,
    side: THREE.DoubleSide,
    transparent: helper || state === 'skipped' || state === 'ghost',
    opacity: helper ? 0.3 : state === 'skipped' ? 0.28 : state === 'ghost' ? 0.14 : 1,
    depthWrite: !helper && state !== 'ghost' && state !== 'skipped',
    polygonOffset: over,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  if (!helper) addBands(m, bands);
  if (state === 'outside') {
    m.emissive.set('#d3202a');
    m.emissiveIntensity = 0.55;
  }
  materials.set(key, m);
  return m;
}

export const partMatrix = (item: Item, part: Part): THREE.Matrix4 =>
  new THREE.Matrix4().fromArray(partOnPlate(item, part));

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
