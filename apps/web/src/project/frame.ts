/** Where a part is and how large it is, seen from the plate. */
import { invert, type Mat4, multiply } from '@alpaca/formats';
import { itemMatrix, meshBox, partOnPlate, quatMatrix } from './meshes.ts';
import type { Item, Part, Quat, Vec3 } from './types.ts';

export interface Frame {
  /** The middle of the part, in bed coordinates. */
  center: Vec3;
  /** Along the part's own sides, in the order of the bed axes that these are closest to. */
  size: Vec3;
  /** The directions of the sides, in the same order; unit vectors in bed coordinates. */
  sides: [Vec3, Vec3, Vec3];
  /** Which of the mesh's axes each side is. */
  axes: readonly [number, number, number];
}

const ORDERS = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
] as const;

const shifted = (m: Mat4, by: ArrayLike<number>): Mat4 => [
  ...m.slice(0, 12),
  m[12] + by[0],
  m[13] + by[1],
  m[14] + by[2],
  1,
];

const apply = (m: Mat4, [x, y, z]: ArrayLike<number> & Iterable<number>): Vec3 => [
  m[0] * x + m[4] * y + m[8] * z + m[12],
  m[1] * x + m[5] * y + m[9] * z + m[13],
  m[2] * x + m[6] * y + m[10] * z + m[14],
];

export function frameOf(item: Item, part: Part): Frame {
  const w = partOnPlate(item, part);
  const { min, max } = meshBox(part.mesh);
  const own = [0, 1, 2].map((k) => w.slice(k * 4, k * 4 + 3) as Vec3);
  const length = own.map((c) => Math.hypot(...c) || 1e-9);
  const unit = own.map((c, k) => c.map((v) => v / length[k]) as Vec3);
  const fit = (order: readonly number[]) =>
    order.reduce((sum, k, i) => sum + Math.abs(unit[k][i]), 0);
  // The first one wins a tie, so nothing changes places for no reason.
  const axes = ORDERS.reduce((best, o) => (fit(o) > fit(best) + 1e-6 ? o : best));
  return {
    center: apply(w, min.map((v, i) => (v + max[i]) / 2) as Vec3),
    size: axes.map((k) => (max[k] - min[k]) * length[k]) as Vec3,
    // Away from the origin of the bed, whichever way the mesh runs.
    sides: axes.map((k, i) => unit[k].map((v) => (unit[k][i] < 0 ? -v : v))) as Frame['sides'],
    axes,
  };
}

export interface Reframe {
  center?: Vec3;
  size?: Vec3;
  /** Around its middle. */
  turn?: Quat;
}

/** The part with another middle or size, or turned. */
export function reframed(item: Item, part: Part, to: Reframe): Part {
  if (!to.center && !to.size && !to.turn) return part;
  const frame = frameOf(item, part);
  let w = partOnPlate(item, part);
  if (to.size) {
    const { min, max } = meshBox(part.mesh);
    const f = [1, 1, 1];
    frame.axes.forEach((k, i) => {
      f[k] = frame.size[i] ? to.size![i] / frame.size[i] : 1;
    });
    const c = min.map((v, i) => (v + max[i]) / 2);
    // biome-ignore format: one column per line
    w = multiply(w, [
      f[0], 0, 0, 0,
      0, f[1], 0, 0,
      0, 0, f[2], 0,
      c[0] * (1 - f[0]), c[1] * (1 - f[1]), c[2] * (1 - f[2]), 1,
    ]);
  }
  if (to.turn) {
    const c = frame.center;
    const back = shifted(w, [-c[0], -c[1], -c[2]]);
    w = shifted(multiply(quatMatrix(to.turn), back), c);
  }
  if (to.center)
    w = shifted(
      w,
      to.center.map((v, i) => v - frame.center[i]),
    );
  return { ...part, matrix: multiply(invert(itemMatrix(item)), w) };
}

/** The placement of a new part whose mesh has its middle at the origin. */
export const placedAt = (item: Item, center: Vec3): Mat4 =>
  multiply(invert(itemMatrix(item)), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...center, 1]);
