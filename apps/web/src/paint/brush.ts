/** Puts paint on a part: along a stroke, on a surface, or wherever a region says. */
import { joined, type Mat4, type Mesh, piecesOf, type Shade, type Split } from '@alpaca/formats';
import { Change, type Coat, pick, shadeAt, withMiddles } from './coat.ts';
import { distanceTo, everywhere, type Region, type Triangle } from './regions.ts';
import { besidesOf, cornersOf } from './surface.ts';

/** A part as it stands on the plate. */
export class Canvas {
  readonly mesh: Mesh;
  /** From the mesh to the plate. */
  readonly matrix: Mat4;
  /** Turns the normals outward again when the part is mirrored. */
  private flip: number;

  constructor(mesh: Mesh, matrix: Mat4) {
    this.mesh = mesh;
    this.matrix = matrix;
    const [a, b, c, , d, e, f, , g, h, i] = matrix;
    this.flip = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e) < 0 ? -1 : 1;
  }

  get facets(): number {
    return this.mesh.indices.length / 3;
  }

  /** The corners of a facet on the plate. */
  triangle(facet: number): number[] {
    const { positions: p, indices } = this.mesh;
    const { matrix: m } = this;
    const out = new Array<number>(9);
    for (let k = 0; k < 3; k++) {
      const v = indices[facet * 3 + k] * 3;
      for (let r = 0; r < 3; r++)
        out[k * 3 + r] = m[r] * p[v] + m[4 + r] * p[v + 1] + m[8 + r] * p[v + 2] + m[12 + r];
    }
    return out;
  }

  /** The direction that a facet looks in; [0, 0, 0] when it has no area. */
  normal(facet: number, t: Triangle = this.triangle(facet)): [number, number, number] {
    const [ux, uy, uz] = [t[3] - t[0], t[4] - t[1], t[5] - t[2]];
    const [vx, vy, vz] = [t[6] - t[0], t[7] - t[1], t[8] - t[2]];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const s = this.flip / (Math.hypot(n[0], n[1], n[2]) || Infinity);
    return [n[0] * s, n[1] * s, n[2] * s];
  }

  /** Whether a triangle looks upward. */
  up(t: Triangle): boolean {
    const z = (t[3] - t[0]) * (t[7] - t[1]) - (t[4] - t[1]) * (t[6] - t[0]);
    return z * this.flip > 0;
  }

  private known: Relief | null = null;
  /** How all facets lie, worked out once. */
  get relief(): Relief {
    if (this.known) return this.known;
    const { matrix: m, facets } = this;
    const { positions: p, indices } = this.mesh;
    const low = new Float32Array(facets);
    const high = new Float32Array(facets);
    const slope = new Float32Array(facets);
    const ground = new Float32Array(facets);
    const c = new Float64Array(9);
    for (let f = 0; f < facets; f++) {
      for (let k = 0; k < 3; k++) {
        const v = indices[f * 3 + k] * 3;
        const [x, y, z] = [p[v], p[v + 1], p[v + 2]];
        c[k * 3] = m[0] * x + m[4] * y + m[8] * z;
        c[k * 3 + 1] = m[1] * x + m[5] * y + m[9] * z;
        c[k * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      }
      low[f] = Math.min(c[2], c[5], c[8]);
      high[f] = Math.max(c[2], c[5], c[8]);
      const [ux, uy, uz] = [c[3] - c[0], c[4] - c[1], c[5] - c[2]];
      const [vx, vy, vz] = [c[6] - c[0], c[7] - c[1], c[8] - c[2]];
      const nz = (ux * vy - uy * vx) * this.flip;
      ground[f] = nz / 2;
      slope[f] = nz / (Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, nz) || Infinity);
    }
    this.known = { low, high, slope, ground };
    return this.known;
  }

  /** The facets that reach into the heights between two others. */
  between(from: number, to: number): number[] {
    const { low, high } = this.relief;
    const found: number[] = [];
    for (let f = 0; f < low.length; f++)
      if (high[f] > from - 0.001 && low[f] < to + 0.001) found.push(f);
    return found;
  }
}

/** For each facet of a part on the plate: */
interface Relief {
  /** the heights it lies between, */
  low: Float32Array;
  high: Float32Array;
  /** the height of its normal: 1 for a level top, 0 for a wall, −1 for a level underside, */
  slope: Float32Array;
  /** and the ground it covers in mm², less than 0 for undersides. */
  ground: Float32Array;
}

/** How a triangle is split so that no side is longer than the limit; null when none is. */
function splitOf(t: Triangle, limit: number): Split | null {
  const long = [0, 1, 2].map((k) => {
    const [i, j] = [((k + 1) % 3) * 3, ((k + 2) % 3) * 3];
    return (
      (t[i] - t[j]) ** 2 + (t[i + 1] - t[j + 1]) ** 2 + (t[i + 2] - t[j + 2]) ** 2 > limit ** 2
    );
  });
  const count = long.filter(Boolean).length;
  if (!count) return null;
  const side = count === 3 ? 0 : long.indexOf(count === 1);
  return { side: side as Split['side'], parts: new Array<Shade>(count + 1).fill(0) };
}

function tint(shade: Shade, t: number[], up: boolean, dab: Dab): Shade {
  const { region, state, fine } = dab;
  if (shade === state) return shade;
  const covered = region.covers(t, up);
  if (covered !== 1) return covered ? state : shade;
  let split: Split;
  if (typeof shade === 'number') {
    const found = splitOf(t, fine);
    if (!found) {
      const [x, y, z] = [0, 1, 2].map((k) => (t[k] + t[3 + k] + t[6 + k]) / 3);
      return region.has(x, y, z) ? state : shade;
    }
    found.parts.fill(shade);
    split = found;
  } else split = shade;
  const six = withMiddles(t);
  let same = true;
  const parts = piecesOf(split).map((corners, i) => {
    const part = tint(split.parts[i], pick(six, corners), up, dab);
    same &&= part === split.parts[i];
    return part;
  });
  return same ? shade : joined(split, parts);
}

export interface Dab {
  region: Region;
  /** The number of the filament, or what the layer calls its states; 0 takes the paint off. */
  state: number;
  /** Edges of the paint are worked out to this many millimetres. */
  fine: number;
}

/** Paints the given facets where the region covers them. */
export function paintFacets(canvas: Canvas, coat: Coat, facets: Iterable<number>, dab: Dab): Coat {
  const change = new Change(coat);
  for (const f of facets) {
    const t = canvas.triangle(f);
    change.put(f, tint(change.get(f), t, canvas.up(t), dab));
  }
  return change.done();
}

/**
 * Paints from the given facets on, as far over the surface as the region reaches. With `way`, the
 * direction of the view, only facets that face the viewer get paint.
 */
export function paintAround(
  canvas: Canvas,
  coat: Coat,
  from: number[],
  dab: Dab,
  way?: ArrayLike<number>,
): Coat {
  const beside = besidesOf(canvas.mesh);
  const change = new Change(coat);
  const seen = new Set(from);
  const queue = [...seen];
  for (let i = 0; i < queue.length; i++) {
    const f = queue[i];
    const t = canvas.triangle(f);
    if (way && i >= from.length) {
      const n = canvas.normal(f, t);
      if (n[0] * way[0] + n[1] * way[1] + n[2] * way[2] >= 0) continue;
    }
    const up = canvas.up(t);
    if (!dab.region.covers(t, up)) continue;
    change.put(f, tint(change.get(f), t, up, dab));
    for (let k = 0; k < 3; k++) {
      const b = beside[f * 3 + k];
      if (b >= 0 && !seen.has(b)) {
        seen.add(b);
        queue.push(b);
      }
    }
  }
  return change.done();
}

/** The facets around one that are reached without crossing an edge sharper than `angle` degrees. */
export function surfaceAround(canvas: Canvas, from: number, angle: number): number[] {
  const beside = besidesOf(canvas.mesh);
  const least = Math.cos((angle * Math.PI) / 180) - 1e-6;
  const normals = new Map([[from, canvas.normal(from)]]);
  const found = [from];
  for (let i = 0; i < found.length; i++) {
    const n = normals.get(found[i])!;
    for (let k = 0; k < 3; k++) {
      const b = beside[found[i] * 3 + k];
      if (b < 0 || normals.has(b)) continue;
      const m = canvas.normal(b);
      // A facet without area has no direction, and the surface goes on behind it.
      const bare = !(m[0] || m[1] || m[2]);
      if (!bare && n[0] * m[0] + n[1] * m[1] + n[2] * m[2] < least) continue;
      normals.set(b, bare ? n : m);
      found.push(b);
    }
  }
  return found;
}

/** The facet that is nearest to a point. */
export function nearest(canvas: Canvas, point: ArrayLike<number>): { facet: number; far: number } {
  const best = { facet: 0, far: Infinity };
  for (let f = 0; f < canvas.facets; f++) {
    const far = distanceTo(canvas.triangle(f), point);
    if (far < best.far) {
      best.facet = f;
      best.far = far;
    }
  }
  return best;
}

/** How much of the surface is in each state, in mm². */
export function measure(canvas: Canvas, coat: Coat): Map<number, number> {
  const areas = new Map<number, number>();
  const add = (shade: Shade, area: number) => {
    if (typeof shade === 'number') areas.set(shade, (areas.get(shade) ?? 0) + area);
    // Halving a side halves the area: two pieces are halves; of three the last is a half and of four
    // all are quarters.
    else if (shade.parts.length === 2) for (const p of shade.parts) add(p, area / 2);
    else if (shade.parts.length === 3)
      shade.parts.forEach((p, i) => {
        add(p, i === 2 ? area / 2 : area / 4);
      });
    else for (const p of shade.parts) add(p, area / 4);
  };
  for (let f = 0; f < canvas.facets; f++) {
    const t = canvas.triangle(f);
    const [ux, uy, uz] = [t[3] - t[0], t[4] - t[1], t[5] - t[2]];
    const [vx, vy, vz] = [t[6] - t[0], t[7] - t[1], t[8] - t[2]];
    const twice = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    add(shadeAt(coat, f), twice / 2);
  }
  return areas;
}

export const whole = (state: number): Dab => ({ region: everywhere, state, fine: 1 });

/** Gives another state to all paint, or bare surface, that is connected with a point. */
export function repaint(
  canvas: Canvas,
  coat: Coat,
  facet: number,
  point: ArrayLike<number>,
  to: number,
): Coat {
  const { mesh } = canvas;
  const from = stateAt(canvas, coat, facet, point);
  if (from === to) return coat;
  const beside = besidesOf(mesh);
  const corners = cornersOf(mesh);

  // Pieces of facets are points on sides that were halved again and again. Two pieces touch when they
  // share a side, or when the side of one is a part of the other's.
  let points = mesh.positions.length / 3;
  const middles = new Map<number, number>();
  const above = new Map<number, number>();
  const key = (a: number, b: number) => (a < b ? a * 2 ** 26 + b : b * 2 ** 26 + a);
  const middle = (a: number, b: number) => {
    const side = key(a, b);
    let m = middles.get(side);
    if (m === undefined) {
      m = points++;
      middles.set(side, m);
      above.set(key(a, m), side);
      above.set(key(m, b), side);
    }
    return m;
  };

  /** Pieces are numbered in the order they are met; `group` leads each to the first of its group. */
  const group: number[] = [];
  const lead = (i: number) => {
    let g = i;
    while (group[g] !== g) {
      group[g] = group[group[g]];
      g = group[g];
    }
    return g;
  };
  const join = (a: number, b: number) => {
    group[lead(a)] = lead(b);
  };
  const owner = new Map<number, number>();
  const sides: Array<[piece: number, side: number]> = [];
  /** The number of the first piece of each facet, −1 for facets that are not reached. */
  const first = new Int32Array(canvas.facets).fill(-1);

  const walk = (shade: Shade, c: number[]) => {
    if (typeof shade !== 'number') {
      const six = [...c, middle(c[1], c[2]), middle(c[0], c[2]), middle(c[0], c[1])];
      const pieces = piecesOf(shade);
      for (let i = 0; i < pieces.length; i++)
        walk(
          shade.parts[i],
          pieces[i].map((q) => six[q]),
        );
    } else if (shade === from) {
      const piece = group.push(group.length) - 1;
      for (let k = 0; k < 3; k++) {
        const side = key(c[k], c[(k + 1) % 3]);
        const other = owner.get(side);
        if (other !== undefined) join(piece, other);
        owner.set(side, piece);
        sides.push([piece, side]);
      }
    }
  };
  const uses = (s: Shade): boolean => (typeof s === 'number' ? s === from : s.parts.some(uses));
  const plain = (f: number) => typeof shadeAt(coat, f) === 'number';

  const facets = [facet];
  const seen = new Uint8Array(canvas.facets);
  seen[facet] = 1;
  for (let i = 0; i < facets.length; i++) {
    const f = facets[i];
    first[f] = group.length;
    const shade = shadeAt(coat, f);
    let alone = typeof shade === 'number';
    for (let k = f * 3; k < f * 3 + 3; k++) {
      const b = beside[k];
      if (b < 0) continue;
      alone &&= plain(b);
      if (seen[b] || !uses(shadeAt(coat, b))) continue;
      seen[b] = 1;
      facets.push(b);
    }
    // Facets that are whole, among others like them, need no sides.
    if (alone) group.push(group.length);
    else walk(shade, [corners[f * 3], corners[f * 3 + 1], corners[f * 3 + 2]]);
  }
  for (const f of facets)
    if (plain(f))
      for (let k = f * 3; k < f * 3 + 3; k++) {
        const b = beside[k];
        if (b > f && seen[b] && plain(b)) join(first[f], first[b]);
      }
  for (const [piece, side] of sides)
    for (let s = above.get(side); s !== undefined; s = above.get(s)) {
      const other = owner.get(s);
      if (other !== undefined) join(piece, other);
    }

  const start = pieceAt(canvas, coat, facet, point, from);
  const wanted = lead(first[facet] + start);
  const change = new Change(coat);
  for (const f of facets) {
    let piece = first[f];
    const swap = (s: Shade): Shade => {
      if (typeof s === 'number') return s === from && lead(piece++) === wanted ? to : s;
      return joined(s, s.parts.map(swap));
    };
    change.put(f, swap(shadeAt(coat, f)));
  }
  return change.done();
}

/** Goes down to the piece of a facet that a point is in. */
function find<T>(
  canvas: Canvas,
  coat: Coat,
  facet: number,
  point: ArrayLike<number>,
  each: (shade: Shade) => void,
  end: (state: number) => T,
): T {
  let shade = shadeAt(coat, facet);
  let t = canvas.triangle(facet);
  while (typeof shade !== 'number') {
    const six = withMiddles(t);
    const pieces = piecesOf(shade).map((q) => pick(six, q));
    let best = 0;
    let least = Infinity;
    pieces.forEach((p, i) => {
      const off = outside(p, point);
      if (off < least) {
        least = off;
        best = i;
      }
    });
    for (let i = 0; i < best; i++) each(shade.parts[i]);
    t = pieces[best];
    shade = shade.parts[best];
  }
  return end(shade);
}

/** The state under a point of a facet. */
export const stateAt = (canvas: Canvas, coat: Coat, facet: number, point: ArrayLike<number>) =>
  find(
    canvas,
    coat,
    facet,
    point,
    () => {},
    (state) => state,
  );

/** How many pieces with this state come before the one under the point. */
function pieceAt(
  canvas: Canvas,
  coat: Coat,
  facet: number,
  point: ArrayLike<number>,
  state: number,
) {
  let n = 0;
  const count = (s: Shade) => {
    if (typeof s !== 'number') s.parts.forEach(count);
    else if (s === state) n++;
  };
  return find(canvas, coat, facet, point, count, () => n);
}

/** 0 for a point inside a triangle, else how far out it is as a share of the triangle. */
function outside(t: number[], p: ArrayLike<number>): number {
  const u = [t[3] - t[0], t[4] - t[1], t[5] - t[2]];
  const v = [t[6] - t[0], t[7] - t[1], t[8] - t[2]];
  const w = [p[0] - t[0], p[1] - t[1], p[2] - t[2]];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const [uu, uv, vv, wu, wv] = [dot(u, u), dot(u, v), dot(v, v), dot(w, u), dot(w, v)];
  const d = uu * vv - uv * uv;
  if (!d) return Infinity;
  const b = (vv * wu - uv * wv) / d;
  const c = (uu * wv - uv * wu) / d;
  return Math.max(0, -b, -c, b + c - 1);
}
