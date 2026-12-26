/** Simple bodies, for objects and for areas in them. */
import { boxOf, type Mesh } from '@alpaca/formats';
import type { Vec3 } from './types.ts';

export const SHAPES = ['box', 'cylinder', 'sphere', 'cone'] as const;
export type Shape = (typeof SHAPES)[number];

/** Around the origin, with the given width, depth and height. */
export function shapeMesh(shape: Shape, [w, d, h]: Vec3): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  if (shape === 'box') {
    for (const z of [-0.5, 0.5])
      for (const [x, y] of [
        [-0.5, -0.5],
        [0.5, -0.5],
        [0.5, 0.5],
        [-0.5, 0.5],
      ])
        positions.push(x * w, y * d, z * h);
    // biome-ignore format: one side per line
    indices.push(
      0, 2, 1, 0, 3, 2,
      4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4,
      1, 2, 6, 1, 6, 5,
      2, 3, 7, 2, 7, 6,
      3, 0, 4, 3, 4, 7,
    );
  } else {
    const n = Math.max(48, Math.min(180, Math.round(Math.max(w, d) * 2)));
    const rings = shape === 'sphere' ? n >> 1 : 1;
    // Rings from bottom to top between two poles; a cone's upper ring is its tip.
    const profile: Array<[number, number]> =
      shape === 'sphere'
        ? Array.from({ length: rings - 1 }, (_, i) => {
            const a = -Math.PI / 2 + (Math.PI * (i + 1)) / rings;
            return [Math.cos(a) / 2, Math.sin(a) / 2];
          })
        : shape === 'cylinder'
          ? [
              [0.5, -0.5],
              [0.5, 0.5],
            ]
          : [[0.5, -0.5]];
    positions.push(0, 0, -h / 2);
    for (const [r, z] of profile)
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        positions.push(Math.cos(a) * r * w, Math.sin(a) * r * d, z * h);
      }
    positions.push(0, 0, h / 2);
    const top = positions.length / 3 - 1;
    const ring = (k: number, i: number) => 1 + k * n + (i % n);
    for (let i = 0; i < n; i++) {
      indices.push(0, ring(0, i + 1), ring(0, i));
      for (let k = 0; k + 1 < profile.length; k++) {
        const [a, b, c, e] = [ring(k, i), ring(k, i + 1), ring(k + 1, i + 1), ring(k + 1, i)];
        indices.push(a, b, c, a, c, e);
      }
      indices.push(ring(profile.length - 1, i), ring(profile.length - 1, i + 1), top);
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

/** Which of the simple bodies a mesh is, if it is one of them. */
export function shapeOf({ positions: p, indices }: Mesh): Shape | null {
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
