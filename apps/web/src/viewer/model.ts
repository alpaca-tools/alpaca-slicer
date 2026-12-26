/** Objects as three.js draws them; shared by the main view and the pictures for the printer. */
import type { PaintLayer, PartType } from '@alpaca/formats';
import * as THREE from 'three';
import { endsOn } from '../engine/layers.ts';
import type { Schema } from '../engine/types.ts';
import { eventsOn, heeded } from '../project/events.ts';
import { slotOf } from '../project/filaments.ts';
import { getMesh, partOnPlate } from '../project/meshes.ts';
import type { Item, Part, Project } from '../project/types.ts';
import type { Catalog } from '../settings/catalog.ts';
import { configOf } from '../settings/edit.ts';
import { ramp } from './colors.ts';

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

/** While marks are painted, objects are grey, so that every mark stands out. */
export const BARE = '#c3c6d2';
/** What needs supports: surfaces that hang over by more than this. The angle goes after the colour, like `~30`. */
const OVERHANG = '#f2a03d';

export const colorOf = (project: Project, item: Item, part: Part): string =>
  (project.filaments[slotOf(item, part)] ?? project.filaments[0])?.color ?? '#9e9e9e';

/**
 * Where a plate goes on with other filaments: heights with their colours, to put after the colour of a
 * part, like `|10.2|#ffffff`.
 */
export function bandsOf(project: Project, plate: string, schema: Schema, catalog: Catalog): string {
  const events = eventsOn(project, plate);
  if (!events.length) return '';
  const items = project.items.filter((i) => i.plate === plate && i.printable);
  // The engine knows an event by the top of the layer that it comes before.
  const ends = endsOn(project, plate, schema, catalog);
  const bottom = (top: number) => ends.findLast((z) => z < top - 1e-4) ?? 0;
  return heeded(events, items, configOf(schema, catalog, project))
    .filter((e) => e.type === 'tool_change')
    .map((e) => `|${bottom(e.z)}|${project.filaments[(e.extruder ?? 1) - 1]?.color ?? '#9e9e9e'}`)
    .join('');
}

/** The colour for each state of a layer of paint. */
export const inksOf =
  (project: Project, layer: PaintLayer) =>
  (state: number): string =>
    (layer === 'color' ? project.filaments[state - 1]?.color : MARKS[state - 1]) ?? '#9e9e9e';

/** What isn't printed itself but changes how things are printed. */
export const HELPERS: Record<Exclude<PartType, 'part'>, string> = {
  negative: '#8f95a8',
  modifier: '#e0b63c',
  support_blocker: MARKS[1],
  support_enforcer: MARKS[0],
};

/**
 * Where the object stands, as far as it changes how it is drawn. Areas and holes shine through their object
 * while it is selected (`seen`), and more so while they are selected themselves (`chosen`).
 */
export type Look = '' | 'outside' | 'skipped' | 'ghost' | 'seen' | 'chosen';
const SHINE: Partial<Record<Look, number>> = { seen: 0.22, chosen: 0.42 };

/** While someone sets up a cut, what is shown of an object ends at these planes. */
export const HALVES = { above: new THREE.Plane(), below: new THREE.Plane() };
export type Half = keyof typeof HALVES;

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

interface Tint {
  map: THREE.DataTexture;
  /** How far up the colours go, in mm. */
  top: { value: number };
}

const tints = new Map<string, Tint>();
const SHADES = 1024;
/**
 * Colours for an object by how thick its layers are, from `least` to `most`. The result goes after the
 * colour of its parts. Later colours for the same object show without any more ado.
 */
export function tintBy(id: string, ends: number[], [least, most]: [number, number]): string {
  let tint = tints.get(id);
  if (!tint) {
    const map = new THREE.DataTexture(new Uint8Array(SHADES * 4), SHADES, 1);
    map.colorSpace = THREE.SRGBColorSpace;
    map.minFilter = map.magFilter = THREE.LinearFilter;
    tint = { map, top: { value: 1 } };
    tints.set(id, tint);
  }
  const top = ends[ends.length - 1] ?? 1;
  const { data } = tint.map.image;
  for (let i = 0, layer = 0; i < SHADES; i++) {
    const z = ((i + 0.5) / SHADES) * top;
    while (layer < ends.length - 1 && ends[layer] < z) layer++;
    const height = ends[layer] - (ends[layer - 1] ?? 0);
    const c = ramp((height - least) / (most - least || 1));
    data!.set([c >> 16, (c >> 8) & 255, c & 255, 255], i * 4);
  }
  tint.map.needsUpdate = true;
  tint.top.value = top;
  return `^${id}`;
}

function addTint(m: THREE.Material, { map, top }: Tint) {
  m.customProgramCacheKey = () => 'tint';
  m.onBeforeCompile = (shader) => {
    shader.uniforms.tint = { value: map };
    shader.uniforms.tintTop = top;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vHeight;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvHeight = (modelMatrix * vec4(transformed, 1.0)).z;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying float vHeight;\nuniform sampler2D tint;\nuniform float tintTop;',
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        diffuseColor.rgb = texture2D(tint, vec2(vHeight / tintTop, 0.5)).rgb;`,
      );
  };
}

/** Tints what faces down and is less steep than so many degrees, unless it lies on the plate. */
function addOverhangs(m: THREE.Material, degrees: number) {
  const color = new THREE.Color(OVERHANG);
  m.customProgramCacheKey = () => 'overhangs';
  m.onBeforeCompile = (shader) => {
    shader.uniforms.overhang = { value: color };
    shader.uniforms.least = { value: Math.cos((degrees * Math.PI) / 180) };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPlace;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvPlace = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vPlace;\nuniform vec3 overhang;\nuniform float least;',
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 faces = normalize(cross(dFdx(vPlace), dFdy(vPlace)));
        if (-faces.z > least && vPlace.z > 0.1) diffuseColor.rgb = overhang;`,
      );
  };
}

/** What a surface looks like. */
export interface Style {
  /** May have bands, a tint or the angle of overhangs (see above) after it. */
  color: string;
  type: PartType;
  look: Look;
  /** Where surfaces share a place, the one with the higher number is seen. */
  level?: number;
  /** Only this side of a cut. */
  half?: Half;
}

const materials = new Map<string, THREE.MeshStandardMaterial>();
export function materialFor({ color, type, look: state, level = 0, half }: Style) {
  const key = `${type === 'part' ? color : type}|${state}|${level}|${half}`;
  let m = materials.get(key);
  if (m) return m;
  const helper = type !== 'part';
  const [base, ...bands] = color.replace(/[~^].*/, '').split('|');
  const steep = /~(.+)/.exec(color);
  const tint = tints.get(/\^(.+)/.exec(color)?.[1] ?? '');
  m = new THREE.MeshStandardMaterial({
    color: helper ? new THREE.Color(HELPERS[type]) : visible(base),
    flatShading: true,
    roughness: 0.52,
    metalness: 0,
    side: THREE.DoubleSide,
    transparent: helper || state === 'skipped' || state === 'ghost',
    opacity: helper
      ? (SHINE[state] ?? 0.3)
      : state === 'skipped'
        ? 0.28
        : state === 'ghost'
          ? 0.14
          : 1,
    depthWrite: !helper && state !== 'ghost' && state !== 'skipped',
    depthTest: !SHINE[state],
    polygonOffset: level > 0,
    polygonOffsetFactor: -0.1 * level,
    polygonOffsetUnits: -4 * level,
    clippingPlanes: half ? [HALVES[half]] : null,
  });
  if (!helper && tint) addTint(m, tint);
  else if (!helper && steep) addOverhangs(m, Number(steep[1]));
  else if (!helper) addBands(m, bands);
  if (state === 'outside') {
    m.emissive.set('#d3202a');
    m.emissiveIntensity = 0.55;
  }
  materials.set(key, m);
  return m;
}

/** White or nearly black, whichever stands out from a filament. */
export function inkFor(color: string): string {
  const { r, g, b } = new THREE.Color(color.split('|')[0]);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.36 ? '#2a2542' : '#ffffff';
}

/** Which way the hatching on a cut runs, in bed coordinates; as long as there are stripes to a millimetre. */
export const HATCH = new THREE.Vector3(1, 1, 0);

/** Fine stripes, as in technical drawings, on what was inside before the cut. */
function addHatch(m: THREE.Material) {
  const before = m.onBeforeCompile;
  const key = m.customProgramCacheKey();
  m.customProgramCacheKey = () => `${key} hatch`;
  m.onBeforeCompile = (shader, renderer) => {
    before.call(m, shader, renderer);
    shader.uniforms.hatch = { value: HATCH };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec3 hatch;\nvarying float vHatch;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvHatch = dot((modelMatrix * vec4(transformed, 1.0)).xyz, hatch);',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vHatch;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float soft = fwidth(vHatch) * 1.5;
        float stripe = smoothstep(0.5 - soft, 0.5 + soft, abs(fract(vHatch) * 2.0 - 1.0));
        diffuseColor.rgb *= mix(0.8, 1.0, mix(stripe, 0.5, clamp(soft * 1.5, 0.0, 1.0)));`,
      );
  };
}

/**
 * The face of a cut, wherever the stencil buffer counts more ways into the solid than out of it. What is
 * drawn gets the highest bit, and holes are drawn only where that is set.
 */
export function capFor(color: string, hole = false): THREE.Material {
  const key = `cap|${color}|${hole}`;
  let m = materials.get(key);
  if (m) return m;
  const [base, ...bands] = color.split('|');
  m = new THREE.MeshStandardMaterial({
    color: hole ? new THREE.Color(base) : visible(base),
    roughness: 0.7,
    metalness: 0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: hole ? -2 : -1,
    polygonOffsetUnits: hole ? -2 : -1,
    stencilWrite: true,
    stencilRef: 0x80,
    stencilFunc: hole ? THREE.LessStencilFunc : THREE.NotEqualStencilFunc,
    stencilFuncMask: hole ? 0xff : 0x7f,
    stencilWriteMask: hole ? 0x7f : 0xff,
    stencilFail: hole ? THREE.ZeroStencilOp : THREE.KeepStencilOp,
    stencilZFail: THREE.ReplaceStencilOp,
    stencilZPass: THREE.ReplaceStencilOp,
  });
  addBands(m, bands);
  if (!hole) addHatch(m);
  materials.set(key, m);
  return m;
}

/** Counts, for one half: every way out of the solid is one more, every way in one less. */
export function countersFor(half: Half): THREE.Material[] {
  return [THREE.BackSide, THREE.FrontSide].map((side) => {
    const op =
      side === THREE.BackSide ? THREE.IncrementWrapStencilOp : THREE.DecrementWrapStencilOp;
    return new THREE.MeshBasicMaterial({
      side,
      depthWrite: false,
      depthTest: false,
      colorWrite: false,
      clippingPlanes: [HALVES[half]],
      stencilWrite: true,
      stencilWriteMask: 0x7f,
      stencilFunc: THREE.AlwaysStencilFunc,
      stencilFail: op,
      stencilZFail: op,
      stencilZPass: op,
    });
  });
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
