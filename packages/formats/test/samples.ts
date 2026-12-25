import type { Mesh } from '../src/mesh.ts';

/** A closed box from 0 to the given size, wound outward. */
export function box(w: number, d: number, h: number): Mesh {
  // biome-ignore format: one corner, one quad per line
  return {
    positions: new Float32Array([
      0, 0, 0,  w, 0, 0,  w, d, 0,  0, d, 0,
      0, 0, h,  w, 0, h,  w, d, h,  0, d, h,
    ]),
    indices: new Uint32Array([
      0, 2, 1,  0, 3, 2,
      4, 5, 6,  4, 6, 7,
      0, 1, 5,  0, 5, 4,
      1, 2, 6,  1, 6, 5,
      2, 3, 7,  2, 7, 6,
      3, 0, 4,  3, 4, 7,
    ]),
  };
}
