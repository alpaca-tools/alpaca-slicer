/**
 * The paint on one part in a form that can be painted on. It comes in blocks of facets that are replaced
 * and never changed, so undo, drawing and saving only touch what is new.
 */
import { type Mesh, piecesOf, readShade, type Shade, writeShade } from '@alpaca/formats';

/** Painted facets with their codes, as the project and the engine know them. */
export type Codes = Array<[facet: number, code: string]>;

const BITS = 10;

export interface Block {
  shades: Map<number, Shade>;
  /** Worked out when they are needed. */
  codes?: Codes;
  shapes?: Map<number, Float32Array>;
}

export type Coat = ReadonlyArray<Block | undefined>;

export const BARE: Coat = [];

const coats = new WeakMap<Codes, Coat>();
const codes = new WeakMap<Coat, Codes>();

export function coatOf(from: Codes | undefined): Coat {
  if (!from?.length) return BARE;
  let coat = coats.get(from);
  if (!coat) {
    const blocks: Block[] = [];
    for (const [facet, code] of from) {
      const shade = readShade(code);
      if (!shade) continue;
      blocks[facet >> BITS] ??= { shades: new Map() };
      blocks[facet >> BITS].shades.set(facet, shade);
    }
    coat = blocks;
    coats.set(from, coat);
    codes.set(coat, from);
  }
  return coat;
}

export function codesOf(coat: Coat): Codes {
  let list = codes.get(coat);
  if (!list) {
    list = coat.flatMap((block) => {
      if (!block) return [];
      block.codes ??= [...block.shades]
        .sort((a, b) => a[0] - b[0])
        .map(([facet, shade]) => [facet, writeShade(shade)]);
      return block.codes;
    });
    codes.set(coat, list);
    if (list.length) coats.set(list, coat);
  }
  return list;
}

export const shadeAt = (coat: Coat, facet: number): Shade =>
  coat[facet >> BITS]?.shades.get(facet) ?? 0;

/** Collects changes; blocks are copied when the first facet in them changes. */
export class Change {
  private from: Coat;
  private blocks: Array<Block | undefined>;
  private fresh = new Set<number>();

  constructor(from: Coat) {
    this.from = from;
    this.blocks = [...from];
  }

  get = (facet: number): Shade => shadeAt(this.blocks, facet);

  put(facet: number, shade: Shade) {
    if (this.get(facet) === shade) return;
    const at = facet >> BITS;
    if (!this.fresh.has(at)) {
      this.fresh.add(at);
      this.blocks[at] = { shades: new Map(this.blocks[at]?.shades) };
    }
    const { shades } = this.blocks[at]!;
    if (shade) shades.set(facet, shade);
    else shades.delete(facet);
  }

  /** The old coat when nothing has changed. */
  done(): Coat {
    return this.fresh.size ? this.blocks : this.from;
  }
}

/** The painted triangles of a block for each state, nine numbers each. */
export function shapesOf(mesh: Mesh, block: Block): Map<number, Float32Array> {
  if (block.shapes) return block.shapes;
  const { positions: p, indices } = mesh;
  const lists = new Map<number, number[]>();
  const add = (shade: Shade, c: number[]) => {
    if (typeof shade === 'number') {
      if (!shade) return;
      const list = lists.get(shade);
      if (list) list.push(...c);
      else lists.set(shade, [...c]);
      return;
    }
    const six = withMiddles(c);
    const pieces = piecesOf(shade);
    for (let i = 0; i < pieces.length; i++) add(shade.parts[i], pick(six, pieces[i]));
  };
  for (const [facet, shade] of block.shades) {
    const [a, b, c] = [0, 1, 2].map((k) => indices[facet * 3 + k] * 3);
    add(shade, [p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2], p[c], p[c + 1], p[c + 2]]);
  }
  block.shapes = new Map([...lists].map(([state, list]) => [state, new Float32Array(list)]));
  return block.shapes;
}

/** Three corners, followed by the middles of the sides opposite to them. */
export function withMiddles(c: ArrayLike<number>): number[] {
  const six = new Array<number>(18);
  for (let k = 0; k < 3; k++) {
    six[k] = c[k];
    six[3 + k] = c[3 + k];
    six[6 + k] = c[6 + k];
    six[9 + k] = (c[3 + k] + c[6 + k]) / 2;
    six[12 + k] = (c[k] + c[6 + k]) / 2;
    six[15 + k] = (c[k] + c[3 + k]) / 2;
  }
  return six;
}

export const pick = (six: number[], [a, b, c]: number[]): number[] => [
  six[a * 3],
  six[a * 3 + 1],
  six[a * 3 + 2],
  six[b * 3],
  six[b * 3 + 1],
  six[b * 3 + 2],
  six[c * 3],
  six[c * 3 + 1],
  six[c * 3 + 2],
];

/** The states that are on it, 0 left out. */
export function statesOf(coat: Coat): number[] {
  const found = new Set<number>();
  const add = (s: Shade) => {
    if (typeof s === 'number') found.add(s);
    else s.parts.forEach(add);
  };
  for (const block of coat) if (block) for (const shade of block.shades.values()) add(shade);
  found.delete(0);
  return [...found].sort((a, b) => a - b);
}
