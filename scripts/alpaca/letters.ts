/** Letters made of strokes, 4 wide and 6 high. */
import { abs, hypot, line, max, min } from './shapes.ts';

const FONT: Record<string, number[][]> = {
  A: [
    [0, 0, 0, 4.4, 1.4, 6, 2.6, 6, 4, 4.4, 4, 0],
    [0, 2.4, 4, 2.4],
  ],
  C: [[4, 4.8, 2.9, 6, 1.1, 6, 0, 4.8, 0, 1.2, 1.1, 0, 2.9, 0, 4, 1.2]],
  E: [
    [4, 0, 0, 0, 0, 6, 4, 6],
    [0, 3, 3.2, 3],
  ],
  I: [[2, 0, 2, 6]],
  L: [[0, 6, 0, 0, 4, 0]],
  P: [[0, 0, 0, 6, 2.9, 6, 4, 5, 4, 3.6, 2.9, 2.6, 0, 2.6]],
  R: [
    [0, 0, 0, 6, 2.9, 6, 4, 5, 4, 3.6, 2.9, 2.6, 0, 2.6],
    [2, 2.6, 4, 0],
  ],
  S: [[4, 5, 2.9, 6, 1.1, 6, 0, 5, 0, 4, 1.1, 3, 2.9, 3, 4, 2, 4, 1, 2.9, 0, 1.1, 0, 0, 1]],
  X: [
    [0, 0, 4, 6],
    [0, 6, 4, 0],
  ],
  Y: [
    [0, 6, 2, 3, 4, 6],
    [2, 3, 2, 0],
  ],
  Z: [[0, 6, 4, 6, 0, 0, 4, 0]],
  0: [[1.1, 0, 0, 1.2, 0, 4.8, 1.1, 6, 2.9, 6, 4, 4.8, 4, 1.2, 2.9, 0, 1.1, 0]],
  1: [[0.8, 4.6, 2.2, 6, 2.2, 0]],
  2: [[0, 4.8, 1.1, 6, 2.9, 6, 4, 4.8, 4, 3.8, 0, 0, 4, 0]],
  3: [[0, 6, 4, 6, 2, 3.6, 4, 2.4, 4, 1.2, 2.9, 0, 1.1, 0, 0, 1.2]],
  4: [[3, 0, 3, 6, 0, 1.8, 4, 1.8]],
  5: [[4, 6, 0.3, 6, 0, 3.4, 2.9, 3.6, 4, 2.6, 4, 1.2, 2.9, 0, 0, 0]],
  6: [[3.4, 6, 1.2, 4.6, 0, 2.4, 0, 1.2, 1.1, 0, 2.9, 0, 4, 1.2, 4, 2.2, 2.9, 3.3, 0.4, 3.1]],
  7: [[0, 6, 4, 6, 1.4, 0]],
};
/** A line of text around the middle, `high` mm high: how far away the nearest stroke is. */
export function text(
  words: string,
  high: number,
  gap = 1.9,
): { at: (x: number, y: number) => number; wide: number } {
  const s = high / 6,
    all: number[][] = [];
  let x = 0;
  for (const c of words) {
    const wide = c === ' ' ? 1.6 : c === 'I' ? 0 : 4,
      from = c === 'I' ? -2 : 0;
    for (const way of FONT[c] ?? [])
      for (let i = 0; i + 3 < way.length; i += 2)
        all.push(
          [way[i] + x + from, way[i + 1], way[i + 2] + x + from, way[i + 3]].map((v) => v * s),
        );
    x += wide + gap;
  }
  const wide = (x - gap) * s,
    half = wide / 2;
  return {
    wide,
    at(u, v) {
      const out = hypot(max(abs(u) - half, 0), max(abs(v) - high / 2, 0));
      if (out > 3) return out;
      let d = 99;
      for (const [a, b, c, e] of all) d = min(d, line(u + half, v + high / 2, a, b, c, e));
      return d;
    },
  };
}
