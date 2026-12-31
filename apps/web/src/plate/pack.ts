/**
 * A plate as text, small enough for a chat: what stands on it, and its layers once it is sliced. The page
 * writes it, and the view in the chat reads it.
 */
import { type Mesh, type Toolpath, weld } from '@alpaca/formats';
import { deflateSync, inflateSync } from 'fflate';
import type { describeResult } from '../commands/print.ts';
import type { Vec3 } from '../project/types.ts';

/** Goes up when an older view couldn't read it any more. The view may be older than the page. */
export const FORMAT = 1;

/** Where corners can be: whole steps from a place, at most 65535 of them. */
export interface Grid {
  min: Vec3;
  step: number;
}

export interface PackedMesh extends Grid {
  vertices: number;
  /** Three for each triangle. */
  corners: number;
  data: string;
}

export interface PackedPath {
  count: number;
  /** First move of each layer, plus one entry at the end. */
  starts: number[];
  /** Top of each layer. */
  z: number[];
  data: string;
}

export interface PlateView {
  version: number;
  plate: number;
  plates: number;
  name: string;
  /** Colours that suit the first filament, each for light and dark. */
  accent: { thread: string; button: string; onButton: string };
  bed: { width: number; depth: number; height: number; type: string };
  filaments: Array<{ color: string; name: string }>;
  meshes: PackedMesh[];
  bodies: Array<{
    mesh: number;
    /** Onto the plate, column by column. */
    matrix: number[];
    /** As `materialFor` takes it, with the heights where other filaments go on. */
    color: string;
    look?: 'outside' | 'skipped';
    /** How high its first layer is and the others are, if they are all the same. */
    layers?: [first: number, others: number];
    paint?: Array<{ mesh: number; color: string }>;
  }>;
  /** Only of the plate as it is now. */
  path?: PackedPath;
  result?: ReturnType<typeof describeResult>;
  /** Before it is sliced. */
  estimate?: { time: string; grams: number; without: string[] };
  /** False for printers that Bambu Studio is not for. */
  studio?: boolean;
  /** Heights at which the print waits for its user. */
  pauses: string[];
}

function toText(columns: Uint8Array[]): string {
  const all = new Uint8Array(columns.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of columns) {
    all.set(c, at);
    at += c.length;
  }
  const small = deflateSync(all);
  let letters = '';
  // All at once would be more arguments than a function takes.
  for (let i = 0; i < small.length; i += 0x8000)
    letters += String.fromCharCode(...small.subarray(i, i + 0x8000));
  return btoa(letters);
}

const toBytes = (text: string) =>
  inflateSync(Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0)));

/**
 * Columns of 16-bit numbers, each as the difference to the one before: first all low bytes, then all high
 * ones, since equal bytes in a row pack best. Differences wrap around, so none is too large.
 */
function columnsOf(values: Uint16Array, wide: number): Uint8Array {
  const n = values.length / wide;
  const out = new Uint8Array(values.length * 2);
  for (let c = 0; c < wide; c++) {
    let last = 0;
    for (let i = 0; i < n; i++) {
      const now = values[i * wide + c];
      const by = ((now - last) << 16) >> 16;
      // Small ones stay small, whichever way they go.
      const code = (by << 1) ^ (by >> 31);
      last = now;
      out[2 * c * n + i] = code & 255;
      out[(2 * c + 1) * n + i] = (code >> 8) & 255;
    }
  }
  return out;
}

function valuesOf(bytes: Uint8Array, wide: number): Uint16Array {
  const n = bytes.length / 2 / wide;
  const out = new Uint16Array(n * wide);
  for (let c = 0; c < wide; c++) {
    let last = 0;
    for (let i = 0; i < n; i++) {
      const code = bytes[2 * c * n + i] | (bytes[(2 * c + 1) * n + i] << 8);
      last = (last + ((code >>> 1) ^ -(code & 1))) & 65535;
      out[i * wide + c] = last;
    }
  }
  return out;
}

// ---- meshes ----

/** Puts corners, nine numbers for each triangle, on a grid. Triangles that vanish there are left out. */
export function snap(corners: Float32Array, { min, step }: Grid): Mesh {
  return weld(corners.map((v, i) => Math.round((v - min[i % 3]) / step)));
}

/** Takes a mesh that lies on the grid already. */
export function packMesh({ positions, indices }: Mesh, grid: Grid): PackedMesh {
  const corners = indices.length;
  const number = new Int32Array(positions.length / 3).fill(-1);
  const order: number[] = [];
  // A corner is told by how long ago it came up first, and 0 is a new one.
  const back = new Uint8Array(corners * 3);
  for (let i = 0; i < corners; i++) {
    const v = indices[i];
    if (number[v] < 0) {
      number[v] = order.push(v) - 1;
      continue;
    }
    const by = order.length - number[v];
    for (let b = 0; b < 3; b++) back[b * corners + i] = (by >> (8 * b)) & 255;
  }
  const places = new Uint16Array(order.length * 3);
  order.forEach((v, k) => {
    for (let c = 0; c < 3; c++) places[k * 3 + c] = positions[v * 3 + c];
  });
  return { ...grid, vertices: order.length, corners, data: toText([columnsOf(places, 3), back]) };
}

export function unpackMesh({ vertices, corners, min, step, data }: PackedMesh): Mesh {
  const bytes = toBytes(data);
  const places = valuesOf(bytes.subarray(0, vertices * 6), 3);
  const back = bytes.subarray(vertices * 6);
  const indices = new Uint32Array(corners);
  let known = 0;
  for (let i = 0; i < corners; i++) {
    const by = back[i] | (back[corners + i] << 8) | (back[2 * corners + i] << 16);
    indices[i] = by ? known - by : known++;
  }
  return { positions: Float32Array.from(places, (v, i) => v * step + min[i % 3]), indices };
}

// ---- layers ----

/** In mm. Lines are far wider than that. */
const STEP = 0.01;
/** Printers purge a little beside the bed. */
const SHIFT = 100;

/** Marks the points between two others that are needed to stay within `tolerance` of the line. */
function markBends(
  p: Float32Array,
  first: number,
  last: number,
  tolerance: number,
  on: Uint8Array,
) {
  const todo = [[first, last]];
  while (todo.length) {
    const [a, b] = todo.pop()!;
    const [x, y, z] = [p[a * 3], p[a * 3 + 1], p[a * 3 + 2]];
    const [dx, dy, dz] = [p[b * 3] - x, p[b * 3 + 1] - y, p[b * 3 + 2] - z];
    const long = dx * dx + dy * dy + dz * dz;
    let far = tolerance * tolerance;
    let at = -1;
    for (let k = a + 1; k < b; k++) {
      const [u, v, w] = [p[k * 3] - x, p[k * 3 + 1] - y, p[k * 3 + 2] - z];
      const t = long && Math.min(1, Math.max(0, (u * dx + v * dy + w * dz) / long));
      const off = (u - dx * t) ** 2 + (v - dy * t) ** 2 + (w - dz * t) ** 2;
      if (off > far) {
        far = off;
        at = k;
      }
    }
    if (at < 0) continue;
    on[at] = 1;
    todo.push([a, at], [at, b]);
  }
}

/** The points that are needed to draw the lines. Of travel only the end is left, where a line may start. */
function pointsOf(path: Toolpath, tolerance: number): { points: number[]; starts: number[] } {
  const { positions, feature, tool, width, height, layerStart } = path;
  const points = [Math.max(0, layerStart[0] - 1)];
  const starts: number[] = [];
  const needed = new Uint8Array(path.count);
  for (let layer = 0; layer + 1 < layerStart.length; layer++) {
    starts.push(points.length);
    const end = layerStart[layer + 1];
    for (let i = layerStart[layer]; i < end; ) {
      const alike = (k: number) =>
        feature[k] === feature[i] &&
        (!feature[i] ||
          (tool[k] === tool[i] &&
            Math.abs(width[k] - width[i]) < STEP / 2 &&
            Math.abs(height[k] - height[i]) < STEP / 2));
      let last = i;
      while (last + 1 < end && alike(last + 1)) last++;
      if (feature[i]) markBends(positions, Math.max(0, i - 1), last, tolerance, needed);
      for (let k = i; k < last; k++) if (needed[k]) points.push(k);
      points.push(last);
      i = last + 1;
    }
  }
  starts.push(points.length);
  return { points, starts };
}

/** Goes through the points of all layers, with the number of the layer. */
function eachPoint(starts: number[], visit: (point: number, layer: number) => void) {
  let layer = 0;
  for (let k = 0; k < starts[starts.length - 1]; k++) {
    while (layer + 2 < starts.length && k >= starts[layer + 1]) layer++;
    visit(k, layer);
  }
}

const byte = (mm: number) => Math.min(255, Math.round(mm / STEP));

/** Without speeds and times. Lines may be off by `tolerance`, in mm. */
export function packPath(path: Toolpath, tolerance = 0.02): PackedPath {
  const { positions, layerZ } = path;
  const { points, starts } = pointsOf(path, tolerance);
  const n = points.length;
  const places = new Uint16Array(n * 2);
  const lift = new Uint16Array(n);
  const looks = new Uint8Array(n * 4);
  eachPoint(starts, (k, layer) => {
    const i = points[k];
    for (let c = 0; c < 2; c++)
      places[k * 2 + c] = Math.round((positions[i * 3 + c] + SHIFT) / STEP);
    if (!path.feature[i]) return;
    // From the layer's own height, which stays exact: the topmost lines are told by it.
    lift[k] = Math.round((positions[i * 3 + 2] - layerZ[layer]) / STEP);
    looks[k] = path.feature[i];
    looks[n + k] = path.tool[i];
    looks[2 * n + k] = byte(path.width[i]);
    looks[3 * n + k] = byte(path.height[i]);
  });
  return {
    count: n,
    starts,
    z: Array.from(layerZ, (z) => Number(z.toFixed(3))),
    data: toText([columnsOf(places, 2), columnsOf(lift, 1), looks]),
  };
}

export function unpackPath({ count: n, starts, z, data }: PackedPath): Toolpath {
  const bytes = toBytes(data);
  const places = valuesOf(bytes.subarray(0, n * 4), 2);
  const lift = valuesOf(bytes.subarray(n * 4, n * 6), 1);
  const look = (column: number) => bytes.slice(n * (6 + column), n * (7 + column));
  const mm = (column: number) => Float32Array.from(look(column), (v) => v * STEP);
  const positions = new Float32Array(n * 3);
  eachPoint(starts, (k, layer) => {
    for (let c = 0; c < 2; c++) positions[k * 3 + c] = places[k * 2 + c] * STEP - SHIFT;
    positions[k * 3 + 2] = (z[layer] ?? 0) + ((lift[k] << 16) >> 16) * STEP;
  });
  return {
    count: n,
    positions,
    feature: look(0),
    tool: look(1),
    width: mm(2),
    height: mm(3),
    speed: new Float32Array(n),
    layerStart: Uint32Array.from(starts),
    layerZ: Float32Array.from(z),
    layerSeconds: new Float32Array(z.length),
  };
}
