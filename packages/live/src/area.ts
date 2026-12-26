/**
 * Flat areas and a memory for what was worked out from them. Areas with the same outline are one object
 * with one number, so every step of slicing can look up its result by the numbers of what goes in. That
 * is what makes a changed setting cheap: the steps before it find their old results.
 */
export interface Area {
  readonly id: number;
  /** xy pairs in millimetres; outer outlines run counter-clockwise, holes clockwise. */
  readonly paths: readonly Float64Array[];
}

export const NOTHING: Area = { id: 0, paths: [] };

/** Keeps the last results; the older half goes when there are too many. */
export class Memo<T> {
  private young = new Map<string, T>();
  private old = new Map<string, T>();
  private limit: number;

  constructor(limit = 4096) {
    this.limit = limit;
  }

  get(key: string, make: () => T): T {
    let v = this.young.get(key);
    if (v !== undefined) return v;
    v = this.old.get(key) ?? make();
    if (this.young.size >= this.limit) {
      this.old = this.young;
      this.young = new Map();
    }
    this.young.set(key, v);
    return v;
  }

  clear() {
    this.young.clear();
    this.old.clear();
  }
}

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

export class Areas {
  private known = new Memo<Area[]>(16384);
  private count = 0;

  of(paths: Float64Array[]): Area {
    if (!paths.length) return NOTHING;
    let h = paths.length;
    for (const p of paths) {
      h = Math.imul(h ^ p.length, 0x9e3779b1);
      for (let i = 0; i < p.length; i++) {
        f64[0] = p[i];
        h = Math.imul(h ^ u32[0], 0x85ebca6b);
        h = Math.imul(h ^ (h >>> 13) ^ u32[1], 0xc2b2ae35);
      }
    }
    const same = this.known.get(String(h), () => []);
    for (const a of same) if (equal(a.paths, paths)) return a;
    const area = { id: ++this.count, paths };
    same.push(area);
    return area;
  }
}

function equal(a: readonly Float64Array[], b: readonly Float64Array[]): boolean {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) {
    const p = a[k];
    const q = b[k];
    if (p.length !== q.length) return false;
    for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) return false;
  }
  return true;
}

/** Twice the signed area is what a cross product gives; this is the area in mm². */
export function areaOf(p: ArrayLike<number>): number {
  let sum = 0;
  let x = p[p.length - 2];
  let y = p[p.length - 1];
  for (let i = 0; i < p.length; i += 2) {
    sum += x * p[i + 1] - p[i] * y;
    x = p[i];
    y = p[i + 1];
  }
  return sum / 2;
}

export const sizeOf = (a: Area): number => a.paths.reduce((sum, p) => sum + areaOf(p), 0);

export type Bounds = [minX: number, minY: number, maxX: number, maxY: number];

export function boundsOf(paths: readonly ArrayLike<number>[]): Bounds {
  const b: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of paths)
    for (let i = 0; i < p.length; i += 2) {
      if (p[i] < b[0]) b[0] = p[i];
      if (p[i + 1] < b[1]) b[1] = p[i + 1];
      if (p[i] > b[2]) b[2] = p[i];
      if (p[i + 1] > b[3]) b[3] = p[i + 1];
    }
  return b;
}

export function contains(p: ArrayLike<number>, x: number, y: number): boolean {
  let inside = false;
  let ax = p[p.length - 2];
  let ay = p[p.length - 1];
  for (let i = 0; i < p.length; i += 2) {
    const bx = p[i];
    const by = p[i + 1];
    if (ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay)) inside = !inside;
    ax = bx;
    ay = by;
  }
  return inside;
}

export interface Island {
  /** The outer outline first, then its holes. */
  paths: Float64Array[];
  bounds: Bounds;
  size: number;
}

const islands = new WeakMap<Area, Island[]>();

/** The connected pieces of an area. */
export function islandsOf(area: Area): Island[] {
  let found = islands.get(area);
  if (found) return found;
  found = [];
  const holes: Array<[Float64Array, number]> = [];
  for (const p of area.paths) {
    const size = areaOf(p);
    if (size > 0) found.push({ paths: [p], bounds: boundsOf([p]), size });
    else holes.push([p, size]);
  }
  for (const [p, size] of holes) {
    let home: Island | undefined;
    if (found.length === 1) home = found[0];
    else
      for (const i of found) {
        const [x, y] = p;
        const b = i.bounds;
        if (x < b[0] || y < b[1] || x > b[2] || y > b[3]) continue;
        if (home && areaOf(home.paths[0]) < areaOf(i.paths[0])) continue;
        if (contains(i.paths[0], x, y)) home = i;
      }
    if (!home) continue;
    home.paths.push(p);
    home.size += size;
  }
  islands.set(area, found);
  return found;
}
