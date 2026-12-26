/**
 * Where layers end. They can follow the shape: thin where a surface slopes, so that its steps hardly show,
 * and thick where walls are upright. The rules are those of OrcaSlicer's adaptive layers, so what is worked
 * out here in a moment is what the exact engine prints.
 */
import type { Mat4, Mesh } from '@alpaca/formats';
import { num, type Values } from './plan.ts';

/** What the faces of a body allow, in the order in which they begin. */
export interface Slopes {
  from: Float64Array;
  to: Float64Array;
  /** How thick a layer may be along a face, for each millimetre of roughness that is put up with. */
  give: Float64Array;
}

export interface Limits {
  first: number;
  /** The height that layers would all have otherwise. */
  even: number;
  least: number;
  most: number;
  /** On a raft the first layer is like any other. */
  raft?: boolean;
}

const EPSILON = 1e-4;
/** From one layer to the next the height changes by no more than this. */
const STEP = 0.04;
/** Along an upright wall, layers may be this thick for each millimetre of roughness. */
const UPRIGHT = 1 / 0.184;
const HAIRS = 1 << 17;

export function slopesOf(bodies: Array<{ mesh: Mesh; matrix: Mat4 }>): Slopes {
  const count = bodies.reduce((n, b) => n + b.mesh.indices.length / 3, 0);
  const from = new Float64Array(count);
  const to = new Float64Array(count);
  const give = new Float64Array(count);
  let f = 0;
  for (const { mesh, matrix: m } of bodies) {
    const { positions: p, indices: t } = mesh;
    const q = new Float64Array(p.length);
    for (let i = 0; i < p.length; i += 3) {
      const [x, y, z] = [p[i], p[i + 1], p[i + 2]];
      q[i] = m[0] * x + m[4] * y + m[8] * z;
      q[i + 1] = m[1] * x + m[5] * y + m[9] * z;
      q[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }
    for (let i = 0; i < t.length; i += 3, f++) {
      const a = t[i] * 3;
      const b = t[i + 1] * 3;
      const c = t[i + 2] * 3;
      const ux = q[b] - q[a];
      const uy = q[b + 1] - q[a + 1];
      const uz = q[b + 2] - q[a + 2];
      const vx = q[c] - q[a];
      const vy = q[c + 1] - q[a + 1];
      const vz = q[c + 2] - q[a + 2];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = Math.abs(ux * vy - uy * vx);
      const side = Math.sqrt(nx * nx + ny * ny);
      const upright = nz <= 1e-5 * Math.sqrt(side * side + nz * nz);
      give[f] = upright ? UPRIGHT : Math.min(UPRIGHT, 1.44 * Math.sqrt(side / nz));
      from[f] = Math.min(q[a + 2], q[b + 2], q[c + 2]);
      to[f] = Math.max(q[a + 2], q[b + 2], q[c + 2]);
    }
  }
  return sorted({ from, to, give });
}

/** By where they begin, to within a hair: that is all that `Climb` needs, and much faster than a true sort. */
function sorted({ from, to, give }: Slopes): Slopes {
  const count = from.length;
  let low = Infinity;
  let high = -Infinity;
  for (const z of from) {
    if (z < low) low = z;
    if (z > high) high = z;
  }
  const scale = high > low ? (HAIRS - 1) / (high - low) : 0;
  const hairs = new Uint32Array(count);
  const next = new Uint32Array(HAIRS + 1);
  for (let i = 0; i < count; i++) {
    hairs[i] = (from[i] - low) * scale;
    next[hairs[i] + 1]++;
  }
  for (let h = 0; h < HAIRS; h++) next[h + 1] += next[h];
  const out = {
    from: new Float64Array(count),
    to: new Float64Array(count),
    give: new Float64Array(count),
  };
  for (let i = 0; i < count; i++) {
    const at = next[hairs[i]]++;
    out.from[at] = from[i];
    out.to[at] = to[i];
    out.give[at] = give[i];
  }
  return out;
}

/** Goes through the faces from the bottom up and tells how thick the next layer may be. */
class Climb {
  private readonly slopes: Slopes;
  /** The faces that the last layer cut through. */
  private readonly open: Int32Array;
  private count = 0;
  private next = 0;
  constructor(slopes: Slopes) {
    this.slopes = slopes;
    this.open = new Int32Array(slopes.from.length);
  }

  /** What the faces at a height allow. */
  here(z: number, rough: number, height: number): number {
    const { from, to, give } = this.slopes;
    const { open } = this;
    while (this.next < from.length && from[this.next] < z) open[this.count++] = this.next++;
    let left = 0;
    for (let i = 0; i < this.count; i++) {
      const f = open[i];
      if (to[f] <= z) continue;
      open[left++] = f;
      if (to[f] >= z + EPSILON) height = Math.min(height, rough * give[f]);
    }
    this.count = left;
    return height;
  }

  /** What the faces allow that begin within the layer: it may also end where they begin. */
  above(z: number, rough: number, height: number): number {
    const { from, to, give } = this.slopes;
    for (let f = this.next; f < from.length && from[f] < z + height; f++)
      if (to[f] >= z + EPSILON) height = Math.min(height, Math.max(from[f] - z, rough * give[f]));
    return height;
  }
}

const between = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Layers for one or more bodies that stand side by side, as [z, height, …] from the plate to `top`. `pace`
 * goes from 0, the finest, to 1, the fastest.
 */
export function adaptive(bodies: Slopes[], top: number, limits: Limits, pace: number): number[] {
  const { first, even, least, most } = limits;
  const rough = pace < 0.5 ? between(least, even, 2 * pace) : between(most, even, 2 * (1 - pace));
  const climbs = bodies.map((b) => new Climb(b));
  const out = limits.raft ? [0, first] : [0, first, first, first];
  let z = first;
  let last = first;
  while (z + EPSILON < top) {
    let height = most;
    for (const c of climbs) height = c.here(z, rough, height);
    height = Math.max(height, least);
    if (height > least) for (const c of climbs) height = c.above(z, rough, height);
    height = Math.min(last + STEP, Math.max(last - STEP, height, least));
    out.push(z, height);
    z += height;
    last = height;
  }
  const rest = top - out[out.length - 2];
  if (rest > 0) out.push(top, Math.min(most, Math.max(least, rest)));
  return out;
}

/** The height that a profile asks for. */
export function heightAt(profile: number[], z: number): number {
  let i = 0;
  while (i + 2 < profile.length && z >= profile[i + 2]) i += 2;
  if (i + 2 >= profile.length) return profile[i + 1];
  const [z1, h1, z2, h2] = profile.slice(i, i + 4);
  return z2 > z1 ? between(h1, h2, (z - z1) / (z2 - z1)) : h2;
}

/**
 * The same layers for bodies of different heights: each gets the profile up to its own top. A prime tower
 * needs that, and takes profiles for the same only when they agree number by number.
 */
export function shared(profile: number[], tops: number[]): number[][] {
  const all: number[] = [];
  const marks = [...new Set(tops)].sort((a, b) => a - b);
  for (let i = 0; i < profile.length; i += 2) {
    while (marks.length && marks[0] < profile[i] - 1e-9) {
      const z = marks.shift()!;
      all.push(z, heightAt(profile, z));
    }
    if (marks.length && marks[0] <= profile[i]) marks.shift();
    all.push(profile[i], profile[i + 1]);
  }
  return tops.map((top) => {
    let end = 0;
    while (end < all.length && all[end] <= top + 1e-9) end += 2;
    return all.slice(0, end);
  });
}

/** Heights at which layers end, by the same steps that Orca takes. */
export function layersOf(top: number, c: Values, profile?: number[]): number[] {
  const first = num(c, 'initial_layer_print_height', 0.2) || 0.2;
  const even = Math.max(0.01, num(c, 'layer_height', 0.2));
  const least = profile?.length
    ? Math.min(even, Math.max(0.01, num(c, 'min_layer_height', 0.07) || 0.07))
    : even;
  const out = [first];
  if (first / 2 >= top) return top > 0 ? out : [];
  let z = first;
  let i = 0;
  while (z + least / 2 < top && out.length < 20000) {
    let h = even;
    if (profile?.length) {
      const at = z + least / 2;
      while (i + 2 < profile.length && at >= profile[i + 2]) i += 2;
      h = Math.max(0.01, heightAt(profile.slice(i, i + 4), at));
    }
    if (z + h / 2 >= top) break;
    z += h;
    out.push(z);
  }
  return out;
}
