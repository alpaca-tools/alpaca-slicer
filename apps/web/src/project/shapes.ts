/** Simple bodies, for objects and for areas in them. */
import { boxOf, type Mesh } from '@alpaca/formats';
import type { Vec3 } from './types.ts';

export const SHAPES = ['box', 'cylinder', 'sphere', 'cone'] as const;
export type Shape = (typeof SHAPES)[number];

/**
 * A closed body from rings around the z axis, bottom to top, between two poles. A ring is a radius and a
 * height; `n` is how many corners it has, and `first` the angle of the first one.
 */
export function ringMesh(
  rings: Array<[number, number]>,
  n: number,
  { low = rings[0][1], high = rings[rings.length - 1][1], x = 1, y = 1, first = 0 } = {},
): Mesh {
  const positions: number[] = [0, 0, low];
  const indices: number[] = [];
  for (const [r, z] of rings)
    for (let i = 0; i < n; i++) {
      const a = first + (i / n) * Math.PI * 2;
      positions.push(Math.cos(a) * r * x, Math.sin(a) * r * y, z);
    }
  positions.push(0, 0, high);
  const top = positions.length / 3 - 1;
  const ring = (k: number, i: number) => 1 + k * n + (i % n);
  for (let i = 0; i < n; i++) {
    indices.push(0, ring(0, i + 1), ring(0, i));
    for (let k = 0; k + 1 < rings.length; k++) {
      const [a, b, c, e] = [ring(k, i), ring(k, i + 1), ring(k + 1, i + 1), ring(k + 1, i)];
      indices.push(a, b, c, a, c, e);
    }
    indices.push(ring(rings.length - 1, i), ring(rings.length - 1, i + 1), top);
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

/** Around the origin, with the given width, depth and height. */
export function shapeMesh(shape: Shape, [w, d, h]: Vec3): Mesh {
  if (shape !== 'box') {
    const n = Math.max(48, Math.min(180, Math.round(Math.max(w, d) * 2)));
    const size = { low: -h / 2, high: h / 2, x: w, y: d };
    if (shape === 'cone') return ringMesh([[0.5, -h / 2]], n, size);
    const rows = shape === 'sphere' ? (n >> 1) - 1 : 2;
    const ring = (i: number): [number, number] => {
      if (shape === 'cylinder') return [0.5, (i - 0.5) * h];
      const a = -Math.PI / 2 + (Math.PI * (i + 1)) / (rows + 1);
      return [Math.cos(a) / 2, (Math.sin(a) / 2) * h];
    };
    return ringMesh(
      Array.from({ length: rows }, (_, i) => ring(i)),
      n,
      size,
    );
  }
  const positions: number[] = [];
  for (const z of [-0.5, 0.5])
    for (const [x, y] of [
      [-0.5, -0.5],
      [0.5, -0.5],
      [0.5, 0.5],
      [-0.5, 0.5],
    ])
      positions.push(x * w, y * d, z * h);
  // biome-ignore format: one side per line
  const indices = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7,
  ];
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

const known = new WeakMap<Mesh, Shape | null>();

/** Which of the simple bodies a mesh is, if it is one of them. */
export function shapeOf(mesh: Mesh): Shape | null {
  if (!known.has(mesh)) known.set(mesh, recognise(mesh));
  return known.get(mesh) ?? null;
}

function recognise({ positions: p, indices }: Mesh): Shape | null {
  const count = p.length / 3;
  if (count > 20_000) return null;
  const { min, max } = boxOf({ positions: p, indices });
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-5 * (1 + Math.abs(a));
  const onSide = (v: number, i: number) => near(v, min[i]) || near(v, max[i]);
  if (count === 8)
    return indices.length === 36 && p.every((v, i) => onSide(v, i % 3)) ? 'box' : null;
  // The others start and end with a pole, and have rings in between.
  const middle = [0, 1].every((i) => near(p[i], (min[i] + max[i]) / 2));
  const poles = near(p[2], min[2]) && near(p[p.length - 1], max[2]);
  if (!middle || !poles || count < 50) return null;
  let low = 0;
  let high = 0;
  for (let v = 1; v < count - 1; v++) {
    if (near(p[v * 3 + 2], min[2])) low++;
    else if (near(p[v * 3 + 2], max[2])) high++;
  }
  const rings = count - 2;
  if (indices.length !== rings * 6) return null;
  if (low === rings) return 'cone';
  if (low === high && low + high === rings) return 'cylinder';
  return low || high ? null : 'sphere';
}
