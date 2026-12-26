/** Meshes live outside the project: they are large, never change and are shared by copies and undo. */
import {
  type Box,
  boxOf,
  emptyBox,
  growBox,
  type Mat4,
  type Mesh,
  multiply,
} from '@alpaca/formats';
import type { Item, Part, Quat, Vec3 } from './types.ts';

const meshes = new Map<string, Mesh>();
let seq = 0;

export const newId = (prefix = 'o'): string =>
  `${prefix}${(++seq).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export function addMesh(mesh: Mesh, id = newId('m')): string {
  meshes.set(id, mesh);
  return id;
}

export function getMesh(id: string): Mesh {
  const m = meshes.get(id);
  if (!m) throw new Error(`The mesh ${id} is gone.`);
  return m;
}

export function matrixOf(position: Vec3, [x, y, z, w]: Quat, [sx, sy, sz]: Vec3): Mat4 {
  return [
    (1 - 2 * (y * y + z * z)) * sx,
    2 * (x * y + z * w) * sx,
    2 * (x * z - y * w) * sx,
    0,
    2 * (x * y - z * w) * sy,
    (1 - 2 * (x * x + z * z)) * sy,
    2 * (y * z + x * w) * sy,
    0,
    2 * (x * z + y * w) * sz,
    2 * (y * z - x * w) * sz,
    (1 - 2 * (x * x + y * y)) * sz,
    0,
    ...position,
    1,
  ];
}

export const quatMatrix = (q: Quat): Mat4 => matrixOf([0, 0, 0], q, [1, 1, 1]);
export const itemMatrix = (item: Item): Mat4 => matrixOf(item.position, item.rotation, item.scale);
export const partOnPlate = (item: Item, part: Part): Mat4 =>
  multiply(itemMatrix(item), part.matrix);

export function quatMultiply(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function axisAngle([x, y, z]: Vec3, degrees: number): Quat {
  const half = (degrees * Math.PI) / 360;
  const n = Math.hypot(x, y, z) || 1;
  const s = Math.sin(half) / n;
  return [x * s, y * s, z * s, Math.cos(half)];
}

/** Turns `from` onto `to`; both unit vectors. */
export function rotationBetween(from: Vec3, to: Vec3): Quat {
  const dot = from[0] * to[0] + from[1] * to[1] + from[2] * to[2];
  if (dot < -0.999999) {
    const axis: Vec3 = Math.abs(from[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const p: Vec3 = [
      from[1] * axis[2] - from[2] * axis[1],
      from[2] * axis[0] - from[0] * axis[2],
      from[0] * axis[1] - from[1] * axis[0],
    ];
    return axisAngle(p, 180);
  }
  const q: Quat = [
    from[1] * to[2] - from[2] * to[1],
    from[2] * to[0] - from[0] * to[2],
    from[0] * to[1] - from[1] * to[0],
    1 + dot,
  ];
  const n = Math.hypot(...q);
  return q.map((v) => v / n) as Quat;
}

/** From a pure rotation, row by row. */
export function quatFromRows(m: number[]): Quat {
  const [a, b, c, d, e, f, g, h, i] = m;
  const t = a + e + i;
  let q: Quat;
  if (t > 0) q = [h - f, c - g, d - b, t + 1];
  else if (a > e && a > i) q = [1 + a - e - i, b + d, c + g, h - f];
  else if (e > i) q = [b + d, 1 + e - a - i, f + h, c - g];
  else q = [c + g, f + h, 1 + i - a - e, d - b];
  const n = Math.hypot(...q) || 1;
  return q.map((v) => v / n) as Quat;
}

const boxes = new WeakMap<Item, Box>();
/** The space the solid parts take up on the bed. */
export function itemBox(item: Item): Box {
  let box = boxes.get(item);
  if (!box) {
    box = emptyBox();
    const m = itemMatrix(item);
    const solid = item.parts.filter((p) => p.type === 'part');
    for (const p of solid.length ? solid : item.parts)
      growBox(box, getMesh(p.mesh).positions, multiply(m, p.matrix));
    boxes.set(item, box);
  }
  return box;
}

export const sizeOf = (b: Box): Vec3 => [
  b.max[0] - b.min[0],
  b.max[1] - b.min[1],
  b.max[2] - b.min[2],
];

/** Meshes are never quite flat. */
const FLAT = 0.02;

/** How many mm² of an object lie flat on the bed. */
export function areaOnBed(item: Item): number {
  const floor = itemBox(item).min[2] + FLAT;
  if (Math.abs(floor - FLAT) > FLAT) return 0;
  let area = 0;
  for (const part of item.parts) {
    if (part.type !== 'part') continue;
    const { positions: p, indices } = getMesh(part.mesh);
    const m = partOnPlate(item, part);
    const at = (row: number, i: number) =>
      m[row] * p[i] + m[row + 4] * p[i + 1] + m[row + 8] * p[i + 2] + m[row + 12];
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t] * 3;
      if (at(2, a) > floor) continue;
      const b = indices[t + 1] * 3;
      const c = indices[t + 2] * 3;
      if (at(2, b) > floor || at(2, c) > floor) continue;
      const [x, y] = [at(0, a), at(1, a)];
      area += Math.abs((at(0, b) - x) * (at(1, c) - y) - (at(1, b) - y) * (at(0, c) - x)) / 2;
    }
  }
  return area;
}

/** Moves the object up or down so that it stands on the bed. */
export function dropped(item: Item): Item {
  const lift = itemBox(item).min[2];
  if (Math.abs(lift) < 1e-5) return item;
  const [x, y, z] = item.position;
  return { ...item, position: [x, y, z - lift] };
}

/** Moves an object's origin to its middle without moving the object. */
export function recentre(item: Item): Item {
  const flat: Item = { ...item, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  const box = itemBox(flat);
  const c = box.min.map((v, i) => (v + box.max[i]) / 2) as Vec3;
  const [x, y, z] = item.rotation;
  const w = item.rotation[3];
  const v = c.map((q, i) => q * item.scale[i]);
  const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  const turned = [
    v[0] + w * t[0] + y * t[2] - z * t[1],
    v[1] + w * t[1] + z * t[0] - x * t[2],
    v[2] + w * t[2] + x * t[1] - y * t[0],
  ];
  return {
    ...item,
    parts: item.parts.map((p) => {
      const m = p.matrix.slice();
      m[12] -= c[0];
      m[13] -= c[1];
      m[14] -= c[2];
      return { ...p, matrix: m };
    }),
    position: item.position.map((p, i) => p + turned[i]) as Vec3,
  };
}

const spaces = new WeakMap<Mesh, Box>();
/** The space a mesh takes up in its own coordinates. */
export function meshBox(id: string): Box {
  const mesh = getMesh(id);
  let box = spaces.get(mesh);
  if (!box) {
    box = boxOf(mesh);
    spaces.set(mesh, box);
  }
  return box;
}
