/**
 * Paint on a mesh, as OrcaSlicer and Bambu Studio store it: a code for each painted facet. A facet is one
 * state as a whole, or it is split at the middle of its sides, again and again, and each piece has a state.
 */

import type { Paint, PaintLayer } from './threemf.ts';

/** A state, or how the facet is split. */
export type Shade = number | Split;

export interface Split {
  /** With one split the side that is split, with two the side that is not; sides are named by the corner opposite. */
  side: 0 | 1 | 2;
  /** Two, three or four pieces, in the engine's order. */
  parts: Shade[];
}

const HIGHEST = 33;

/** Reads a code from its end, one nibble per character; null when it makes no sense. */
export function readShade(code: string): Shade | null {
  let i = code.length;
  const next = () => (i > 0 ? Number.parseInt(code[--i], 16) : Number.NaN);
  const shade = (depth: number): Shade | null => {
    const n = next();
    if (Number.isNaN(n) || depth > 40) return null;
    const splits = n & 3;
    if (!splits) {
      let state = n >> 2;
      if (state === 3) {
        const more = next();
        state = more === 15 ? next() + 18 : more + 3;
      }
      return Number.isNaN(state) ? null : state;
    }
    const side = splits === 3 ? 0 : n >> 2;
    if (side === 3) return null;
    const parts = new Array<Shade>(splits + 1);
    for (let k = splits; k >= 0; k--) {
      const part = shade(depth + 1);
      if (part === null) return null;
      parts[k] = part;
    }
    return { side: side as Split['side'], parts };
  };
  return shade(0);
}

const hex = (n: number) => n.toString(16).toUpperCase();

/** The code for a facet; empty when there is no paint on it. */
export function writeShade(shade: Shade): string {
  if (!shade) return '';
  const out: string[] = [];
  const put = (s: Shade) => {
    if (typeof s !== 'number') {
      out.push(hex((s.side << 2) | (s.parts.length - 1)));
      for (let k = s.parts.length - 1; k >= 0; k--) put(s.parts[k]);
    } else if (s < 3) out.push(hex(s << 2));
    else if (s < 18) out.push('C', hex(s - 3));
    else out.push('C', 'F', hex(Math.min(s, HIGHEST) - 18));
  };
  put(shade);
  return out.reverse().join('');
}

/** The same split with new pieces, or one state when they are all alike. */
export function joined(split: Split, parts: Shade[]): Shade {
  const [first] = parts;
  if (typeof first === 'number' && parts.every((p) => p === first)) return first;
  return { side: split.side, parts };
}

export function mapShade(shade: Shade, to: (state: number) => number): Shade {
  if (typeof shade === 'number') return to(shade);
  return joined(
    shade,
    shade.parts.map((p) => mapShade(p, to)),
  );
}

/**
 * The corners of the pieces of a split facet, as indices into its three corners and the middles of its
 * sides: 0, 1 and 2 are the corners, 3, 4 and 5 the middles of the sides opposite to them.
 */
const PIECES: number[][][][] = [
  // One side split: the one opposite to `side`.
  [0, 1, 2].map((s) => {
    const [a, b, c] = [s, (s + 1) % 3, (s + 2) % 3];
    return [
      [a, b, 3 + a],
      [3 + a, c, a],
    ];
  }),
  // Two sides split: all but the one opposite to `side`.
  [0, 1, 2].map((s) => {
    const [a, b, c] = [s, (s + 1) % 3, (s + 2) % 3];
    return [
      [a, 3 + c, 3 + b],
      [3 + c, b, 3 + b],
      [b, c, 3 + b],
    ];
  }),
  // All sides split.
  [
    [
      [0, 5, 4],
      [5, 1, 3],
      [3, 2, 4],
      [5, 3, 4],
    ],
  ],
];

export const piecesOf = (split: Split): number[][] =>
  PIECES[split.parts.length - 2][split.parts.length === 4 ? 0 : split.side];

/** The states that one painted facet uses. */
export function paintStates(code: string, into = new Set<number>()): Set<number> {
  const add = (s: Shade) => {
    if (typeof s === 'number') into.add(s);
    else s.parts.forEach(add);
  };
  const shade = readShade(code);
  if (shade !== null) add(shade);
  return into;
}

/** The same facet with other states, or an empty string when no paint is left. */
export function mapPaint(code: string, to: (state: number) => number): string {
  const shade = readShade(code);
  return shade === null ? '' : writeShade(mapShade(shade, to));
}

/** The paint of a mesh on some of its facets, which are counted anew. */
export function paintOn(paint: Paint, facets: ArrayLike<number>): Paint {
  const own: Paint = {};
  for (const [layer, codes] of Object.entries(paint) as Array<[PaintLayer, [number, string][]]>) {
    const known = new Map(codes);
    const left: [number, string][] = [];
    for (let i = 0; known.size && i < facets.length; i++) {
      const code = known.get(facets[i]);
      if (code) left.push([i, code]);
    }
    if (left.length) own[layer] = left;
  }
  return own;
}
