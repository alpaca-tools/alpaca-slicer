/**
 * Which layers of a painted part print in which colour. The rules are OrcaSlicer's: what lies behind the
 * paint of a wall gets its colour, and so do some layers under a painted top and over an underside.
 */
import { piecesOf, type Shade } from '@alpaca/formats';
import type { Canvas } from './brush.ts';
import { type Block, type Coat, pick, withMiddles } from './coat.ts';
import { besidesOf } from './surface.ts';

export interface Layers {
  /** Top of each layer. */
  z: ArrayLike<number>;
  /** How many layers from a top down, and from an underside up, take its colour. */
  top: number;
  bottom: number;
  /** Width of the outermost line. */
  line: number;
}

/** For each state the layers that show it, as bits that say why. */
type Marks = Map<number, Uint8Array>;
const WALL = 1;
const TOP = 2;
const UNDERSIDE = 4;
const SHELL = 8;

/** Steeper surfaces only colour the lines that they touch. */
const FLAT = 0.98;
const SIZE = 1024;

/** The flat faces of a part: tops and undersides, each in one piece as far as it goes. */
interface Flats {
  /** 1 for facets on a top, −1 on an underside, 0 for all others. */
  side: Int8Array;
  /** How wide the face is that a facet belongs to. */
  width: Float32Array;
  /** How much of its edge is also an edge of the part, from 0 to 1. The rest meets a wall. */
  free: Float32Array;
}

const flats = new WeakMap<Canvas, Flats>();

function flatsOf(canvas: Canvas): Flats {
  let found = flats.get(canvas);
  if (found) return found;
  const { mesh, facets } = canvas;
  const { slope, ground } = canvas.relief;
  const besides = besidesOf(mesh);
  const side = Int8Array.from(slope, (z) => (z > FLAT ? 1 : z < -FLAT ? -1 : 0));
  const width = new Float32Array(facets);
  const free = new Float32Array(facets);
  const seen = new Uint8Array(facets);
  for (let start = 0; start < facets; start++) {
    if (!side[start] || seen[start]) continue;
    const face = [start];
    seen[start] = 1;
    let [area, edge, open] = [0, 0, 0];
    for (let i = 0; i < face.length; i++) {
      const f = face[i];
      const t = canvas.triangle(f);
      area += Math.abs(ground[f]);
      for (let k = 0; k < 3; k++) {
        const g = besides[f * 3 + k];
        if (g >= 0 && side[g] === side[f]) {
          if (!seen[g]) face.push(g);
          seen[g] = 1;
          continue;
        }
        const [a, b] = [k * 3, ((k + 1) % 3) * 3];
        const length = Math.hypot(t[a] - t[b], t[a + 1] - t[b + 1]);
        edge += length;
        const o = g < 0 ? null : canvas.triangle(g);
        // At an edge of the part the neighbour turns back, at a wall it goes on.
        if (!o || (o[2] + o[5] + o[8] - t[2] - t[5] - t[8]) * side[f] < 0) open += length;
      }
    }
    for (const f of face) {
      width[f] = edge ? (2 * area) / edge : 0;
      free[f] = edge ? open / edge : 0;
    }
  }
  found = { side, width, free };
  flats.set(canvas, found);
  return found;
}

/** The heights at which an engine cuts, and where the part ends in flat faces. */
interface Cuts {
  /** The first layer that is cut above a height. */
  above: (height: number) => number;
  /** The highest and the lowest layer when flat faces cover them, else −1. Walls don't show there. */
  capped: number;
  floored: number;
}

interface Known {
  layers: Layers;
  cuts: Cuts;
  /** Paint comes in blocks that never change, so only new ones are looked at again. */
  marks: WeakMap<Block, Marks>;
  bare: Block[];
}
const known = new WeakMap<Canvas, Known>();

function cutsOf(canvas: Canvas, { z, line }: Layers): Cuts {
  const count = z.length;
  const middle = Float64Array.from(z, (top, l) => ((l ? z[l - 1] : 0) + top) / 2);
  const above = (height: number) => {
    let low = 0;
    let high = count;
    while (low < high) {
      const l = (low + high) >> 1;
      if (middle[l] > height) high = l;
      else low = l + 1;
    }
    return low;
  };
  const { side, width } = flatsOf(canvas);
  const { low, high, ground } = canvas.relief;
  let [lowest, highest] = [Infinity, -Infinity];
  for (let f = 0; f < canvas.facets; f++) {
    if (low[f] < lowest) lowest = low[f];
    if (high[f] > highest) highest = high[f];
  }
  const [first, last] = [above(lowest), above(highest) - 1];
  // Beyond the outermost cut all is one face when nearly everything there is flat.
  const covered = (up: 1 | -1, cut: number) => {
    let [all, flat] = [0, 0];
    for (let f = 0; f < canvas.facets; f++) {
      if (ground[f] * up <= 0 || (up > 0 ? high[f] <= cut : low[f] >= cut)) continue;
      const beyond = up > 0 ? high[f] - Math.max(low[f], cut) : Math.min(high[f], cut) - low[f];
      const area = ground[f] * up * (high[f] > low[f] ? beyond / (high[f] - low[f]) : 1);
      all += area;
      if (side[f] === up && width[f] >= line / 2) flat += area;
    }
    return flat > 0.9 * all;
  };
  return {
    above,
    capped: last >= 0 && covered(1, middle[last]) ? last : -1,
    floored: first < count && covered(-1, middle[first]) ? first : -1,
  };
}

/** For each state the layers that show it: 1 where it does. State 0 is the part's own filament. */
export function layersOf(canvas: Canvas, coat: Coat, layers: Layers): Map<number, Uint8Array> {
  let entry = known.get(canvas);
  if (entry?.layers !== layers) {
    entry = { layers, cuts: cutsOf(canvas, layers), marks: new WeakMap(), bare: [] };
    known.set(canvas, entry);
  }
  const { cuts, marks, bare } = entry;
  const all: Marks = new Map();
  for (let i = 0; i * SIZE < canvas.facets; i++) {
    bare[i] ??= { shades: new Map() };
    const block = coat[i] ?? bare[i];
    let own = marks.get(block);
    if (!own) {
      own = marksOf(canvas, block, i, layers, cuts);
      marks.set(block, own);
    }
    for (const [state, bits] of own) {
      const sum = all.get(state);
      if (!sum) all.set(state, bits.slice());
      else for (let l = 0; l < sum.length; l++) sum[l] |= bits[l];
    }
  }
  for (const bits of all.values()) {
    if (cuts.capped >= 0 && !(bits[cuts.capped] & TOP)) bits[cuts.capped] = 0;
    if (cuts.floored >= 0 && !(bits[cuts.floored] & UNDERSIDE)) bits[cuts.floored] = 0;
    for (let l = 0; l < bits.length; l++) bits[l] = bits[l] ? 1 : 0;
  }
  return all;
}

function marksOf(
  canvas: Canvas,
  block: Block,
  index: number,
  { z, top, bottom, line }: Layers,
  { above }: Cuts,
): Marks {
  const count = z.length;
  const { side, width, free } = flatsOf(canvas);
  const marks: Marks = new Map();
  const mark = (state: number, from: number, to: number, why: number) => {
    if (to < 0 || from >= count || from > to) return;
    let bits = marks.get(state);
    if (!bits) {
      bits = new Uint8Array(count);
      marks.set(state, bits);
    }
    for (let l = Math.max(0, from); l <= Math.min(count - 1, to); l++) bits[l] |= why;
  };
  /** How many layers deep the colour of a flat face goes; each one starts further inside. */
  const depth = (f: number, slope: number, layer: number) => {
    const height = z[layer] - (layer ? z[layer - 1] : 0);
    const strip = slope < 1 ? (height * slope) / Math.sqrt(1 - slope * slope) : Infinity;
    const room = Math.min(width[f], strip) - line / 2;
    if (room < 0) return 0;
    const step = 2 * line - height * (1 - Math.PI / 4);
    const inside = Math.min(room / (step * 2 * free[f]), (strip - line / 2) / step);
    return Math.min(side[f] > 0 ? top : bottom, 1 + Math.floor(inside));
  };
  const { low, high, slope } = canvas.relief;
  const put = (state: number, f: number, bottommost: number, topmost: number) => {
    const from = above(bottommost);
    const to = above(topmost);
    mark(state, from, to - 1, WALL);
    if (!side[f]) return;
    if (side[f] > 0) {
      const deep = from ? depth(f, slope[f], Math.min(count, from) - 1) : 0;
      if (!deep) return;
      mark(state, from - 1, to - 1, TOP);
      mark(state, Math.max(1, from - deep), from - 2, SHELL);
    } else {
      const deep = from < count ? depth(f, -slope[f], from) : 0;
      if (!deep) return;
      mark(state, from, to, UNDERSIDE);
      mark(state, to + 1, to + deep - 1, SHELL);
    }
  };
  const putSplit = (shade: Shade, t: number[], f: number) => {
    if (typeof shade === 'number')
      return put(shade, f, Math.min(t[2], t[5], t[8]), Math.max(t[2], t[5], t[8]));
    const six = withMiddles(t);
    const pieces = piecesOf(shade);
    for (let i = 0; i < pieces.length; i++) putSplit(shade.parts[i], pick(six, pieces[i]), f);
  };
  for (let f = index * SIZE; f < Math.min(canvas.facets, (index + 1) * SIZE); f++) {
    const shade = block.shades.get(f) ?? 0;
    if (typeof shade === 'number') put(shade, f, low[f], high[f]);
    else putSplit(shade, canvas.triangle(f), f);
  }
  return marks;
}
