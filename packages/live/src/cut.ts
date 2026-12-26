/** Cuts a mesh into closed outlines, a block of layers at a time. */
import type { Mat4 } from '@alpaca/formats';

/** Layers that are cut together; a triangle is only looked at for the blocks that it reaches. */
export const BLOCK = 8;
/** Ends of an outline that lie closer than this are joined where the mesh has a hole. */
const GAP = 2;

const f64 = new Float64Array(2);
const u32 = new Uint32Array(f64.buffer);

export class Body {
  private xyz: Float64Array;
  private starts: Uint32Array;
  private list: Uint32Array;
  private mirrored: boolean;
  private indices: Uint32Array;
  private planes: Float64Array;
  /** The first plane that cuts each triangle, and the one after the last. */
  private from: Uint32Array;
  private to: Uint32Array;
  private mates: Int32Array | null;
  /** The last round in which a triangle was passed. */
  private seen: Uint32Array;
  private round = 0;

  /** `planes` are the heights to cut at, ascending. */
  constructor(positions: Float32Array, indices: Uint32Array, m: Mat4, planes: Float64Array) {
    this.indices = indices;
    this.planes = planes;
    const n = positions.length;
    const p = new Float64Array(n);
    for (let i = 0; i < n; i += 3) {
      const x = positions[i];
      const y = positions[i + 1];
      const z = positions[i + 2];
      p[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
      p[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      p[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }
    this.xyz = p;
    this.mirrored =
      m[0] * (m[5] * m[10] - m[9] * m[6]) -
        m[4] * (m[1] * m[10] - m[9] * m[2]) +
        m[8] * (m[1] * m[6] - m[5] * m[2]) <
      0;

    // Planes 0 … below(z) - 1 lie at or under z.
    const below = counter(planes);
    const triangles = indices.length / 3;
    const from = new Uint32Array(triangles);
    const to = new Uint32Array(triangles);
    const blocks = Math.ceil(planes.length / BLOCK);
    const starts = new Uint32Array(blocks + 1);
    const last = (t: number) => (to[t] > from[t] ? Math.floor((to[t] - 1) / BLOCK) : -1);
    for (let t = 0; t < triangles; t++) {
      const a = p[indices[t * 3] * 3 + 2];
      const b = p[indices[t * 3 + 1] * 3 + 2];
      const c = p[indices[t * 3 + 2] * 3 + 2];
      from[t] = below(Math.min(a, b, c));
      to[t] = below(Math.max(a, b, c));
      for (let k = Math.floor(from[t] / BLOCK); k <= last(t); k++) starts[k + 1]++;
    }
    for (let k = 0; k < blocks; k++) starts[k + 1] += starts[k];
    const next = starts.slice();
    const list = new Uint32Array(starts[blocks]);
    for (let t = 0; t < triangles; t++)
      for (let k = Math.floor(from[t] / BLOCK); k <= last(t); k++) list[next[k]++] = t;
    this.starts = starts;
    this.list = list;
    this.from = from;
    this.to = to;
    this.mates = matesOf(indices, n / 3);
    this.seen = new Uint32Array(this.mates ? triangles : 0);
  }

  /** The outlines of each layer of a block. They may touch or cross. */
  block(k: number): Float64Array[][] {
    return this.mates ? this.walk(k, this.mates) : this.gather(k);
  }

  /** On a closed surface each cut goes on in the next triangle until it is back where it began. */
  private walk(k: number, mates: Int32Array): Float64Array[][] {
    const { xyz: p, planes, indices, list, from, to, seen } = this;
    const up = !this.mirrored;
    const first = k * BLOCK;
    const count = Math.min(BLOCK, planes.length - first);
    const layers: Float64Array[][] = Array.from({ length: count }, () => []);
    const round = this.round;
    this.round += count;
    const end = this.starts[k + 1];
    const ring: number[] = [];
    for (let l = 0; l < count; l++) {
      const plane = first + l;
      const z = planes[plane];
      const now = round + l + 1;
      for (let n = this.starts[k]; n < end; n++) {
        const begin = list[n];
        if (plane < from[begin] || plane >= to[begin] || seen[begin] === now) continue;
        ring.length = 0;
        let t = begin;
        do {
          seen[t] = now;
          const h = t * 3;
          const a = indices[h] * 3;
          const b = indices[h + 1] * 3;
          const c = indices[h + 2] * 3;
          const A = p[a + 2] >= z === up;
          const B = p[b + 2] >= z === up;
          const C = p[c + 2] >= z === up;
          // The solid lies on the left of the way to the side that goes up.
          if (B && !A) {
            cross(p, a, b, z, ring);
            t = Math.floor(mates[h] / 3);
          } else if (C && !B) {
            cross(p, b, c, z, ring);
            t = Math.floor(mates[h + 1] / 3);
          } else {
            cross(p, c, a, z, ring);
            t = Math.floor(mates[h + 2] / 3);
          }
        } while (t !== begin);
        if (ring.length >= 6) layers[l].push(Float64Array.from(ring));
      }
    }
    return layers;
  }

  /** On a surface with holes the pieces are gathered first and then joined by their ends. */
  private gather(k: number): Float64Array[][] {
    const { xyz: p, planes, indices, list, mirrored } = this;
    const first = k * BLOCK;
    const count = Math.min(BLOCK, planes.length - first);
    const cuts: number[][] = Array.from({ length: count }, () => []);
    const end = this.starts[k + 1];
    for (let n = this.starts[k]; n < end; n++) {
      const t = list[n] * 3;
      const a = indices[t] * 3;
      const b = indices[mirrored ? t + 2 : t + 1] * 3;
      const c = indices[mirrored ? t + 1 : t + 2] * 3;
      const za = p[a + 2];
      const zb = p[b + 2];
      const zc = p[c + 2];
      for (let l = 0; l < count; l++) {
        const z = planes[first + l];
        const A = za >= z;
        const B = zb >= z;
        const C = zc >= z;
        if (A === B && B === C) continue;
        // The solid lies on the left of the way from the edge going down to the edge going up.
        const out = cuts[l];
        if (A !== B && B !== C) {
          if (A) {
            cross(p, a, b, z, out);
            cross(p, b, c, z, out);
          } else {
            cross(p, b, c, z, out);
            cross(p, a, b, z, out);
          }
        } else if (B !== C) {
          if (B) {
            cross(p, b, c, z, out);
            cross(p, c, a, z, out);
          } else {
            cross(p, c, a, z, out);
            cross(p, b, c, z, out);
          }
        } else if (C) {
          cross(p, c, a, z, out);
          cross(p, a, b, z, out);
        } else {
          cross(p, a, b, z, out);
          cross(p, c, a, z, out);
        }
      }
    }
    return cuts.map(chain);
  }
}

const known = new WeakMap<Uint32Array, Int32Array | null>();

/**
 * For each side of each triangle the same side of the triangle next to it, or null when the surface is
 * not closed. Side h runs from corner h to the next one, on the neighbour the other way round.
 */
export function matesOf(indices: Uint32Array, corners: number): Int32Array | null {
  let mates = known.get(indices);
  if (mates === undefined) {
    mates = findMates(indices, corners);
    known.set(indices, mates);
  }
  return mates;
}

function findMates(indices: Uint32Array, corners: number): Int32Array | null {
  const n = indices.length;
  const endOf = (h: number) => indices[h % 3 === 2 ? h - 2 : h + 1];
  // Sides are sorted by their lower corner, so that only a few are compared with each other.
  const starts = new Uint32Array(corners + 1);
  for (let h = 0; h < n; h++) starts[Math.min(indices[h], endOf(h)) + 1]++;
  for (let v = 0; v < corners; v++) starts[v + 1] += starts[v];
  const next = starts.slice();
  const sides = new Uint32Array(n);
  for (let h = 0; h < n; h++) sides[next[Math.min(indices[h], endOf(h))]++] = h;
  const mates = new Int32Array(n).fill(-1);
  const open = new Map<number, number[]>();
  for (let v = 0; v < corners; v++) {
    const end = starts[v + 1];
    if (end - starts[v] > 64) {
      open.clear();
      for (let i = starts[v]; i < end; i++) {
        const h = sides[i];
        const out = indices[h] === v;
        const other = out ? endOf(h) : indices[h];
        // Outgoing sides wait for incoming ones under their own number, and the other way round.
        const waiting = open.get(out ? -1 - other : other);
        const mate = other === v ? h : waiting?.pop();
        if (mate !== undefined) {
          mates[h] = mate;
          mates[mate] = h;
        } else {
          const key = out ? other : -1 - other;
          const list = open.get(key);
          if (list) list.push(h);
          else open.set(key, [h]);
        }
      }
      for (let i = starts[v]; i < end; i++) if (mates[sides[i]] < 0) return null;
      continue;
    }
    for (let i = starts[v]; i < end; i++) {
      const h = sides[i];
      if (mates[h] >= 0) continue;
      const a = indices[h];
      const b = endOf(h);
      if (a === b) {
        mates[h] = h;
        continue;
      }
      let j = i + 1;
      while (j < end && (mates[sides[j]] >= 0 || indices[sides[j]] !== b || endOf(sides[j]) !== a))
        j++;
      if (j === end) return null;
      mates[h] = sides[j];
      mates[sides[j]] = h;
    }
  }
  return mates;
}

/** Returns how many planes lie at or under a height. */
function counter(planes: Float64Array): (z: number) => number {
  const n = planes.length;
  if (!n) return () => 0;
  let step = Infinity;
  for (let i = 1; i < n; i++) step = Math.min(step, planes[i] - planes[i - 1]);
  if (!Number.isFinite(step) || step <= 0) step = 1;
  const z0 = planes[0];
  const size = Math.ceil((planes[n - 1] - z0) / step) + 1;
  const table = new Uint32Array(size + 1);
  for (let k = 0, i = 0; k <= size; k++) {
    while (i < n && planes[i] <= z0 + k * step) i++;
    table[k] = i;
  }
  return (z) => {
    if (z < z0) return 0;
    if (z >= planes[n - 1]) return n;
    let i = table[Math.floor((z - z0) / step)];
    while (i < n && planes[i] <= z) i++;
    while (i > 0 && planes[i - 1] > z) i--;
    return i;
  };
}

/** Where an edge passes a height. Always worked out from its lower end, so both triangles agree on it. */
function cross(p: Float64Array, u: number, v: number, z: number, out: number[]) {
  let a = u;
  let b = v;
  if (
    p[a + 2] > p[b + 2] ||
    (p[a + 2] === p[b + 2] && (p[a] > p[b] || (p[a] === p[b] && p[a + 1] > p[b + 1])))
  ) {
    a = v;
    b = u;
  }
  const f = (z - p[a + 2]) / (p[b + 2] - p[a + 2]);
  // + 0 turns -0 into 0, so both compare and hash alike.
  out.push(p[a] + (p[b] - p[a]) * f + 0, p[a + 1] + (p[b + 1] - p[a + 1]) * f + 0);
}

/**
 * Drops the points in the middle of straight sides. They lie where a cut passes from one triangle to the
 * next, so without them a straight wall has the same outline on every layer.
 */
function corners(ring: Float64Array): Float64Array {
  const n = ring.length;
  const out = new Float64Array(n);
  let m = 0;
  const straight = (x0: number, y0: number, x: number, y: number, x1: number, y1: number) => {
    const ux = x - x0;
    const uy = y - y0;
    const vx = x1 - x0;
    const vy = y1 - y0;
    const off = ux * vy - uy * vx;
    const along = ux * vx + uy * vy;
    const long = vx * vx + vy * vy;
    return off * off <= 1e-12 * long && along >= 0 && along <= long;
  };
  for (let i = 0; i < n; i += 2) {
    const x = ring[i];
    const y = ring[i + 1];
    const k = i + 2 === n ? 0 : i + 2;
    if (m && straight(out[m - 2], out[m - 1], x, y, ring[k], ring[k + 1])) continue;
    out[m] = x;
    out[m + 1] = y;
    m += 2;
  }
  const first = m > 6 && straight(out[m - 2], out[m - 1], out[0], out[1], out[2], out[3]) ? 2 : 0;
  return out.subarray(first, m);
}

/**
 * Leaves out points of a closed outline, as long as none of them lies further than `by` from the rest.
 * Goes once around: a side is made longer until it would miss one of the points it passes.
 */
export function lighter(raw: Float64Array, by: number): Float64Array {
  const ring = corners(raw);
  const n = ring.length;
  if (n <= 8 || by <= 0) return ring;
  // A point that sticks out is a corner for sure, wherever the outline was begun.
  let start = 0;
  let most = -Infinity;
  for (let i = 0; i < n; i += 2) {
    const v = ring[i] + ring[i + 1] * 0.6180339887;
    if (v > most) {
      most = v;
      start = i;
    }
  }
  let ax = ring[start];
  let ay = ring[start + 1];
  const out = [ax, ay];
  let px = ax;
  let py = ay;
  // Directions from the last corner that pass all points since then nearly enough lie between these.
  let rx = 0;
  let ry = 0;
  let lx = 0;
  let ly = 0;
  let free = true;
  let far = 0;
  for (let k = 2; k <= n; k += 2) {
    const i = start + k >= n ? start + k - n : start + k;
    const x = ring[i];
    const y = ring[i + 1];
    let dx = x - ax;
    let dy = y - ay;
    let d = Math.sqrt(dx * dx + dy * dy);
    if (!free && (rx * dy - ry * dx < 0 || dx * ly - dy * lx < 0 || d < far - by)) {
      out.push(px, py);
      ax = px;
      ay = py;
      dx = x - ax;
      dy = y - ay;
      d = Math.sqrt(dx * dx + dy * dy);
      free = true;
      far = 0;
    }
    if (d > by) {
      const sin = by / d;
      const cos = Math.sqrt(1 - sin * sin);
      const ux = dx / d;
      const uy = dy / d;
      const nrx = ux * cos + uy * sin;
      const nry = uy * cos - ux * sin;
      const nlx = ux * cos - uy * sin;
      const nly = uy * cos + ux * sin;
      if (free || rx * nry - ry * nrx > 0) {
        rx = nrx;
        ry = nry;
      }
      if (free || nlx * ly - nly * lx > 0) {
        lx = nlx;
        ly = nly;
      }
      free = false;
      if (d > far) far = d;
    }
    px = x;
    py = y;
  }
  return out.length >= 6 ? Float64Array.from(out) : ring;
}

/** Joins cuts (x1 y1 x2 y2, …) to closed outlines by their ends. */
export function chain(cuts: number[]): Float64Array[] {
  const n = cuts.length / 4;
  if (!n) return [];
  let size = 8;
  while (size < n * 2) size *= 2;
  const table = new Int32Array(size).fill(-1);
  const slot = (x: number, y: number) => {
    f64[0] = x;
    f64[1] = y;
    let h = Math.imul(u32[0] ^ Math.imul(u32[1], 0x9e3779b1), 0x85ebca6b);
    h ^= Math.imul(u32[2] ^ Math.imul(u32[3], 0xc2b2ae35), 0x27d4eb2f);
    h ^= h >>> 15;
    return h & (size - 1);
  };
  for (let i = 0; i < n; i++) {
    let k = slot(cuts[i * 4], cuts[i * 4 + 1]);
    while (table[k] >= 0) k = (k + 1) & (size - 1);
    table[k] = i;
  }
  const used = new Uint8Array(n);
  const after = (i: number): number => {
    const x = cuts[i * 4 + 2];
    const y = cuts[i * 4 + 3];
    for (let k = slot(x, y); table[k] >= 0; k = (k + 1) & (size - 1)) {
      const j = table[k];
      if (!used[j] && cuts[j * 4] === x && cuts[j * 4 + 1] === y) return j;
    }
    return -1;
  };
  const loops: Float64Array[] = [];
  const open: number[][] = [];
  for (let i = 0; i < n; i++) {
    if (used[i]) continue;
    const points: number[] = [];
    let j = i;
    for (;;) {
      used[j] = 1;
      points.push(cuts[j * 4], cuts[j * 4 + 1]);
      const next = after(j);
      if (next < 0) break;
      j = next;
    }
    const x = cuts[j * 4 + 2];
    const y = cuts[j * 4 + 3];
    if (x === points[0] && y === points[1]) {
      if (points.length >= 6) loops.push(Float64Array.from(points));
    } else {
      points.push(x, y);
      open.push(points);
    }
  }
  if (open.length) mend(open, loops);
  return loops;
}

/** Closes outlines of meshes with holes: the nearest ends first, as long as they are near. */
function mend(open: number[][], loops: Float64Array[]) {
  const rest = open.length > 400 ? open.sort((a, b) => b.length - a.length).slice(0, 400) : open;
  while (rest.length) {
    const line = rest.pop()!;
    for (;;) {
      const x = line[line.length - 2];
      const y = line[line.length - 1];
      let best = -1;
      let near = GAP;
      for (let i = 0; i < rest.length; i++) {
        const d = Math.hypot(rest[i][0] - x, rest[i][1] - y);
        if (d < near) {
          near = d;
          best = i;
        }
      }
      const home = Math.hypot(line[0] - x, line[1] - y);
      if (home <= near) {
        if (line.length >= 6) loops.push(Float64Array.from(line));
        break;
      }
      if (best < 0) break;
      line.push(...rest.splice(best, 1)[0]);
    }
  }
}
