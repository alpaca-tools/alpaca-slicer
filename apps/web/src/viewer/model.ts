/** Objects as three.js draws them; shared by the main view and the pictures for the printer. */
import type { Mat4, PaintLayer, PartType } from '@alpaca/formats';
import * as THREE from 'three';
import { endsOn } from '../engine/layers.ts';
import type { Schema } from '../engine/types.ts';
import { eventsOn, heeded } from '../project/events.ts';
import { slotOf } from '../project/filaments.ts';
import { getMesh, partOnPlate } from '../project/meshes.ts';
import { SHAPES, type Shape } from '../project/shapes.ts';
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

/** Something of our own in the shader of a material. It knows `vPlace`, where on the plate it is. */
interface Step {
  /** Steps with the same name are the same code. */
  name: string;
  uniforms?: Record<string, THREE.IUniform>;
  /** Declarations. */
  head?: string;
  /** Changes `diffuseColor`. */
  color?: string;
  /** Changes `normal`. */
  normal?: string;
  /** Changes `gl_FragColor`, with the light in it. */
  lit?: string;
}

function addSteps(m: THREE.Material, steps: Step[]) {
  const code = (what: 'head' | 'color' | 'normal' | 'lit') =>
    steps.map((s) => (s[what] ? `{${s[what]}}` : '')).join('\n');
  m.customProgramCacheKey = () => steps.map((s) => s.name).join();
  m.onBeforeCompile = (shader) => {
    for (const s of steps) Object.assign(shader.uniforms, s.uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPlace;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvPlace = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      );
    const heads = steps.map((s) => s.head ?? '').join('\n');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vPlace;\n${heads}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${code('color')}`)
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>\n${code('normal')}`,
      )
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>\n${code('lit')}`);
  };
}

/** Changes the colour at certain heights over the plate. */
function bandStep(bands: string[]): Step[] {
  const value: THREE.Vector4[] = [];
  for (let i = 0; i + 1 < bands.length; i += 2) {
    const { r, g, b } = visible(bands[i + 1]);
    value.push(new THREE.Vector4(r, g, b, Number(bands[i])));
  }
  const count = value.length;
  if (!count) return [];
  return [
    {
      name: `bands ${count}`,
      uniforms: { bands: { value } },
      head: `uniform vec4 bands[${count}];`,
      color: `for (int i = 0; i < ${count}; i++) if (vPlace.z > bands[i].w) diffuseColor.rgb = bands[i].rgb;`,
    },
  ];
}

/** Every layer bulges a little, as it does in a print. Seen from afar they melt into a smooth surface. */
const layerStep = (first: number, others: number): Step => ({
  name: 'layers',
  uniforms: { layers: { value: new THREE.Vector2(first, others) } },
  head: 'uniform vec2 layers;',
  normal: `
    float layer = (vPlace.z - layers.x) / layers.y;
    float seen = 1.0 - smoothstep(0.14, 0.42, fwidth(layer));
    float bulge = fract(layer) * 2.0 - 1.0;
    vec3 up = viewMatrix[2].xyz;
    float steep = smoothstep(0.02, 0.3, 1.0 - abs(dot(normal, up)));
    normal = normalize(normal + up * bulge * bulge * bulge * 0.7 * seen * steep);`,
});

/** How far up a print has grown that was just opened. */
export const GROWN = { value: 0 };

/** Shows only what has grown, with the last layers still hot. What is seen from the inside is solid. */
const growthStep: Step = {
  name: 'growth',
  uniforms: { grown: GROWN },
  head: 'uniform float grown;',
  color: 'if (vPlace.z > grown) discard;',
  lit: `
    float hot = gl_FrontFacing ? smoothstep(grown - 1.8, grown, vPlace.z) : 1.0;
    gl_FragColor.rgb = mix(gl_FragColor.rgb, diffuseColor.rgb * 0.5 + vec3(0.55, 0.36, 0.2), hot * 0.85);`,
};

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

const tintStep = ({ map, top }: Tint): Step => ({
  name: 'tint',
  uniforms: { tint: { value: map }, tintTop: top },
  head: 'uniform sampler2D tint;\nuniform float tintTop;',
  color: 'diffuseColor.rgb = texture2D(tint, vec2(vPlace.z / tintTop, 0.5)).rgb;',
});

/** Tints what faces down and is less steep than so many degrees, unless it lies on the plate. */
const overhangStep = (degrees: number): Step => ({
  name: 'overhangs',
  uniforms: {
    overhang: { value: new THREE.Color(OVERHANG) },
    least: { value: Math.cos((degrees * Math.PI) / 180) },
  },
  head: 'uniform vec3 overhang;\nuniform float least;',
  color: `
    vec3 faces = normalize(cross(dFdx(vPlace), dFdy(vPlace)));
    if (-faces.z > least && vPlace.z > 0.1) diffuseColor.rgb = overhang;`,
});

/** A body that is marked where it meets the surface of an object. */
export interface Mark {
  shape: Shape;
  /** From the plate into the body, which reaches from −1 to 1 there. */
  into: Mat4;
  /** Stripes from one side to the other. */
  stripes: number;
  /** How much it stands out, from 0 to 1. */
  weight: number;
}

/** So many marks can be on one object. */
const MARKS_AT_MOST = 32;
interface Marked {
  into: { value: THREE.Matrix4[] };
  /** The shape, the stripes and the weight of each. */
  looks: { value: THREE.Vector3[] };
  count: { value: number };
}
const marked = new Map<string, Marked>();

/** Marks bodies on the surface of an object. Later ones for the same object show without any more ado. */
export function markOn(id: string, marks: Mark[]): string {
  let m = marked.get(id);
  if (!m) {
    m = { into: { value: [] }, looks: { value: [] }, count: { value: 0 } };
    for (let i = 0; i < MARKS_AT_MOST; i++) {
      m.into.value.push(new THREE.Matrix4());
      m.looks.value.push(new THREE.Vector3());
    }
    marked.set(id, m);
  }
  const shown = marks.slice(-MARKS_AT_MOST);
  shown.forEach(({ shape, into, stripes, weight }, i) => {
    m.into.value[i].fromArray(into);
    m.looks.value[i].set(SHAPES.indexOf(shape), stripes, weight);
  });
  m.count.value = shown.length;
  return id;
}

/** Hatched like a cut in a technical drawing, since it is about what is inside. */
const markStep = ({ into, looks, count }: Marked): Step => ({
  name: 'marks',
  uniforms: { markInto: into, markLooks: looks, markCount: count },
  head: `
    uniform mat4 markInto[${MARKS_AT_MOST}];
    uniform vec3 markLooks[${MARKS_AT_MOST}];
    uniform int markCount;`,
  color: `
    float lightness = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
    vec3 markInk = lightness > 0.36 ? vec3(0.023, 0.018, 0.054) : vec3(1.0);
    float inked = 0.0;
    for (int i = 0; i < ${MARKS_AT_MOST}; i++) {
      if (i >= markCount) break;
      vec3 q = (markInto[i] * vec4(vPlace, 1.0)).xyz;
      vec3 look = markLooks[i];
      float round = length(q.xy);
      float far = look.x < 0.5 ? max(max(abs(q.x), abs(q.y)), abs(q.z))
        : look.x < 1.5 ? max(round, abs(q.z))
        : look.x < 2.5 ? length(q)
        : max(round * 2.0 / max(1.0 - q.z, 0.001), abs(q.z));
      float pixel = max(fwidth(far), 0.0001);
      float within = 1.0 - smoothstep(1.0 - pixel, 1.0, far);
      float edge = 1.0 - smoothstep(pixel, pixel * 2.2, abs(1.0 - pixel * 1.5 - far));
      float across = dot(q, vec3(0.5774)) * look.y * 0.5;
      float soft = max(fwidth(across) * 1.5, 0.0001);
      float stripe = smoothstep(0.5 - soft, 0.5 + soft, abs(fract(across) * 2.0 - 1.0));
      float hatch = mix(stripe, 0.5, clamp(soft * 1.5 - 0.3, 0.0, 1.0));
      inked = max(inked, max(within * (0.14 + 0.36 * hatch), edge * within * 0.95) * look.z);
    }
    diffuseColor.rgb = mix(diffuseColor.rgb, markInk, inked);`,
});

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
  /** How high the first layer is and how high the others are, to show their lines. */
  layers?: [first: number, others: number];
  /** Just opened, and shown only as far as it has grown. */
  growing?: boolean;
  /** What `markOn` said: there are marks on it. */
  marks?: string;
}

const materials = new Map<string, THREE.MeshStandardMaterial>();
export function materialFor(style: Style) {
  const { color, type, look: state, level = 0, half, layers, growing, marks = '' } = style;
  const plain = [type === 'part' ? color : type, state, level, half, layers, growing];
  const key = [...plain, marks].join('|');
  let m = materials.get(key);
  if (m) return m;
  const helper = type !== 'part';
  const [base, ...bands] = color.replace(/[~^].*/, '').split('|');
  const steep = /~(.+)/.exec(color);
  const tint = tints.get(/\^(.+)/.exec(color)?.[1] ?? '');
  const marking = marked.get(marks);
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
  if (!helper) {
    const colors = tint
      ? [tintStep(tint)]
      : steep
        ? [overhangStep(Number(steep[1]))]
        : bandStep(bands);
    const lines = layers ? [layerStep(...layers)] : [];
    addSteps(m, [
      ...colors,
      ...(marking ? [markStep(marking)] : []),
      ...lines,
      ...(growing ? [growthStep] : []),
    ]);
  }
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
const hatchStep: Step = {
  name: 'hatch',
  uniforms: { hatch: { value: HATCH } },
  head: 'uniform vec3 hatch;',
  color: `
    float across = dot(vPlace, hatch);
    float soft = fwidth(across) * 1.5;
    float stripe = smoothstep(0.5 - soft, 0.5 + soft, abs(fract(across) * 2.0 - 1.0));
    diffuseColor.rgb *= mix(0.8, 1.0, mix(stripe, 0.5, clamp(soft * 1.5, 0.0, 1.0)));`,
};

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
  addSteps(m, [...bandStep(bands), ...(hole ? [] : [hatchStep])]);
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
